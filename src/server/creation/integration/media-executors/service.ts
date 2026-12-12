import { join } from "node:path";
import { executorCredentialTarget } from "../../../../shared/creation/media-executors.js";
import { validateCreativeMedia } from "../../../creative/assets/media.js";
import {
  MediaExecutorError,
  type CreationMediaExecutorPort,
  type ExternalMediaBinding,
  type ExternalMediaChoice,
  type MediaPoll,
  type MediaRequest,
} from "../../media-executors/contracts.js";
import { decodedImage } from "../rendering/image-result.js";
import type { MediaApiProtocolRegistry } from "./api-provider.js";
import { mediaExecutorCredentials } from "./credentials.js";
import { MediaExecutorCatalog } from "./executor-catalog.js";
import { MediaExecutorConfiguration } from "./executor-configuration.js";
import { MediaExecutorRevisions, type StoredExecutor } from "./executor-revisions.js";
import type { ApiMediaPreset } from "./presets.js";

const maxRecoveryRevisionSpan = 64;

function matchesBoundCredential(
  binding: ExternalMediaBinding,
  bound: Record<string, unknown>,
  candidate: Record<string, unknown>,
) {
  if (
    typeof bound.authGeneration === "number" &&
    typeof candidate.authGeneration === "number" &&
    candidate.authGeneration !== bound.authGeneration
  )
    return false;
  if (typeof bound.credentialId === "string") {
    // Shared key validity is checked against live MediaCredentials.keyRevision; executor continuity checks the linked credentialId.
    return binding.credentialRevision !== undefined && candidate.credentialId === bound.credentialId;
  }
  return (
    binding.credentialRevision === undefined &&
    typeof candidate.credentialId !== "string" &&
    typeof bound.apiKey === "string" &&
    typeof candidate.apiKey === "string" &&
    candidate.apiKey === bound.apiKey &&
    candidate.baseUrl === bound.baseUrl
  );
}

function assertSharedCredentialActive(
  owner: string,
  credentialId: string,
  expectedKeyRevision: number,
  credentials: ReturnType<typeof mediaExecutorCredentials>,
  expectedTarget?: string,
) {
  const active = expectedTarget
    ? credentials.shared.metadata(owner, credentialId, expectedTarget)
    : credentials.shared.inspect(owner, credentialId);
  if (active.keyRevision !== expectedKeyRevision) throw new MediaExecutorError("conflict");
  return active;
}

async function assertContinuousAuthorization(
  owner: string,
  binding: ExternalMediaBinding,
  current: StoredExecutor,
  bound: StoredExecutor,
  boundCredential: Record<string, unknown>,
  currentCredential: Record<string, unknown>,
  revisions: MediaExecutorRevisions,
  credentials: ReturnType<typeof mediaExecutorCredentials>,
) {
  if (!matchesBoundCredential(binding, boundCredential, currentCredential)) throw new MediaExecutorError("conflict");
  if (current.revision === binding.revision) return;
  if (
    typeof boundCredential.authGeneration === "number" &&
    Number.isSafeInteger(boundCredential.authGeneration) &&
    boundCredential.authGeneration >= 1 &&
    boundCredential.authGeneration <= binding.revision &&
    boundCredential.authGeneration === currentCredential.authGeneration
  )
    return;
  // Legacy records without authGeneration fall back to a bounded intermediate history scan.
  if (current.revision - binding.revision > maxRecoveryRevisionSpan) throw new MediaExecutorError("conflict");
  for (let rev = binding.revision + 1; rev < current.revision; rev++) {
    const step = (await revisions.revision(owner, binding.executorId, rev)).value;
    if (!step?.enabled || step.preset !== binding.preset || step.kind !== binding.kind)
      throw new MediaExecutorError("conflict");
    const stepCredential = await credentials.open(owner, step);
    if (!matchesBoundCredential(binding, boundCredential, stepCredential)) throw new MediaExecutorError("conflict");
  }
  if (!bound.enabled) throw new MediaExecutorError("conflict");
}

async function resolveRecoveryConnection(
  owner: string,
  binding: ExternalMediaBinding,
  signal: AbortSignal,
  revisions: MediaExecutorRevisions,
  catalog: MediaExecutorCatalog,
  credentials: ReturnType<typeof mediaExecutorCredentials>,
) {
  signal.throwIfAborted();
  const newest = await revisions.newest(owner, binding.executorId);
  const current = newest.value;
  if (!current?.enabled) throw new MediaExecutorError("notFound");
  if (current.preset !== binding.preset || current.kind !== binding.kind || current.revision < binding.revision)
    throw new MediaExecutorError("conflict");
  const bound =
    current.revision === binding.revision
      ? current
      : (await revisions.revision(owner, binding.executorId, binding.revision)).value;
  if (
    !bound?.enabled ||
    bound.preset !== binding.preset ||
    bound.presetVersion !== binding.presetVersion ||
    bound.kind !== binding.kind
  )
    throw new MediaExecutorError("conflict");
  const boundCredential = await credentials.open(owner, bound);
  const currentCredential = current === bound ? boundCredential : await credentials.open(owner, current);
  await assertContinuousAuthorization(
    owner,
    binding,
    current,
    bound,
    boundCredential,
    currentCredential,
    revisions,
    credentials,
  );
  const preset = catalog.findPreset(binding.preset, binding.presetVersion);
  const storedTarget =
    typeof boundCredential.credentialTarget === "string" ? boundCredential.credentialTarget : undefined;
  let apiKey: string;
  let baseUrl: string;
  let sharedTarget: string | undefined;
  let sharedCredentialId: string | undefined;
  if (typeof boundCredential.credentialId === "string") {
    sharedCredentialId = boundCredential.credentialId;
    // Verify against the exact bound preset target when installed; otherwise rely on stored target or credential id
    // rather than guessing from a newer preset version whose provider could differ.
    sharedTarget = preset ? executorCredentialTarget(preset) : storedTarget;
    assertSharedCredentialActive(owner, sharedCredentialId, binding.credentialRevision!, credentials, sharedTarget);
    if (!preset) throw new MediaExecutorError("versionUnavailable");
    const shared = await credentials.shared.resolve(owner, sharedCredentialId, sharedTarget!);
    if (shared.keyRevision !== binding.credentialRevision) throw new MediaExecutorError("conflict");
    if (!(await catalog.cli.available(preset.id, preset.version))) throw new MediaExecutorError("notFound");
    baseUrl = catalog.endpoint(preset, shared.baseUrl);
    apiKey = shared.apiKey;
  } else {
    if (!preset) throw new MediaExecutorError("versionUnavailable");
    if (!(await catalog.cli.available(preset.id, preset.version))) throw new MediaExecutorError("notFound");
    baseUrl = catalog.endpoint(preset, bound.baseUrl);
    if (boundCredential.baseUrl !== baseUrl) throw new MediaExecutorError("authentication");
    apiKey = boundCredential.apiKey as string;
  }
  const latest = (await revisions.newest(owner, binding.executorId)).value;
  if (!latest?.enabled || latest.revision !== current.revision) throw new MediaExecutorError("conflict");
  // Final synchronous recheck after all awaits so shared credential deletion or rotation cannot race provider dispatch.
  if (sharedCredentialId && sharedTarget) {
    const verified = assertSharedCredentialActive(
      owner,
      sharedCredentialId,
      binding.credentialRevision!,
      credentials,
      sharedTarget,
    );
    if (catalog.endpoint(preset, verified.baseUrl) !== baseUrl) throw new MediaExecutorError("conflict");
  }
  signal.throwIfAborted();
  return {
    connection: { apiKey, baseUrl },
    provider: catalog.provider(preset),
    root: newest.root,
    value: bound,
    confirmCurrent: current.revision === binding.revision,
  };
}

/** Binds provider operations to the same executor and credential revisions throughout a job. */
export class CreationMediaExecutors implements CreationMediaExecutorPort {
  private readonly revisions: MediaExecutorRevisions;
  private readonly catalog: MediaExecutorCatalog;
  private readonly credentials: ReturnType<typeof mediaExecutorCredentials>;
  private readonly configuration: MediaExecutorConfiguration;

  constructor(
    stateRoot: string,
    env: NodeJS.ProcessEnv = process.env,
    send: typeof fetch = fetch,
    presets?: readonly ApiMediaPreset[],
    protocols?: MediaApiProtocolRegistry,
  ) {
    const root = join(stateRoot, "creation-media");
    this.revisions = new MediaExecutorRevisions(root);
    this.credentials = mediaExecutorCredentials(root, () => this.revisions.count(), env);
    this.catalog = new MediaExecutorCatalog(root, env, send, presets, protocols);
    this.configuration = new MediaExecutorConfiguration(this.revisions, this.catalog, this.credentials);
  }

  private async confirm(
    root: string,
    value: StoredExecutor,
    result: MediaPoll,
    keyRevision?: number,
    recordStatus = true,
  ) {
    if (result.state !== "succeeded") return;
    try {
      if (value.kind === "image") await decodedImage(result.bytes);
      else await validateCreativeMedia("video", "generated.mp4", result.bytes);
    } catch {
      throw new MediaExecutorError("invalidResult");
    }
    if (!recordStatus || (value.status !== "unverified" && keyRevision === undefined)) return;
    // A connection status write must not lose an original the provider already returned.
    try {
      await this.revisions.recordConfirmation(root, value.revision, keyRevision);
    } catch {}
  }

  async cliCatalog() {
    return this.catalog.cli.catalog();
  }

  async cliInstructions(id: string, revision: number) {
    return this.catalog.cli.instructions(id, revision);
  }

  async registerCli(id: string, revision: number, fingerprint: string, signal: AbortSignal) {
    return this.catalog.cli.register(id, revision, fingerprint, signal);
  }

  list(owner: string) {
    return this.configuration.list(owner);
  }

  saveCredential(owner: string, input: unknown) {
    return this.configuration.saveCredential(owner, input);
  }

  removeCredential(owner: string, id: string, revision: number) {
    return this.configuration.removeCredential(owner, id, revision);
  }

  save(owner: string, input: unknown) {
    return this.configuration.save(owner, input);
  }

  remove(owner: string, id: string, revision: number) {
    return this.configuration.remove(owner, id, revision);
  }

  async bind(owner: string, selection: ExternalMediaChoice): Promise<ExternalMediaBinding> {
    const { value } = await this.revisions.newest(owner, selection.executorId);
    if (!value?.enabled || value.kind !== selection.kind) throw new MediaExecutorError("notFound");
    const credential = await this.credentials.open(owner, value);
    const preset = this.catalog.findPreset(value.preset, value.presetVersion);
    if (!preset) {
      if (typeof credential.credentialId === "string") {
        const storedTarget = typeof credential.credentialTarget === "string" ? credential.credentialTarget : undefined;
        if (storedTarget) this.credentials.shared.metadata(owner, credential.credentialId, storedTarget);
        else this.credentials.shared.inspect(owner, credential.credentialId);
      }
      throw new MediaExecutorError("versionUnavailable");
    }
    if (!(await this.catalog.cli.available(preset.id, preset.version))) throw new MediaExecutorError("notFound");
    const configuredModel = typeof credential.model === "string" ? credential.model : undefined;
    const model = selection.model ?? configuredModel ?? preset.models[0]!.id;
    if ((configuredModel && configuredModel !== model) || !preset.models.some((item) => item.id === model))
      throw new MediaExecutorError("invalidInput");
    let credentialRevision: number | undefined;
    if (typeof credential.credentialId === "string") {
      const saved = this.credentials.shared.metadata(owner, credential.credentialId, executorCredentialTarget(preset));
      this.catalog.endpoint(preset, saved.baseUrl);
      credentialRevision = saved.keyRevision;
    } else this.catalog.endpoint(preset, value.baseUrl);
    return {
      ...selection,
      model,
      preset: value.preset,
      presetVersion: value.presetVersion,
      revision: value.revision,
      ...(credentialRevision ? { credentialRevision } : {}),
    };
  }

  async assertBound(owner: string, binding: ExternalMediaBinding) {
    const { value } = await this.revisions.newest(owner, binding.executorId);
    if (!value?.enabled || value.kind !== binding.kind) throw new MediaExecutorError("notFound");
    if (
      value.revision !== binding.revision ||
      value.preset !== binding.preset ||
      value.presetVersion !== binding.presetVersion
    )
      throw new MediaExecutorError("conflict");
    const credential = await this.credentials.open(owner, value);
    if (typeof credential.credentialId === "string") {
      if (binding.credentialRevision === undefined) throw new MediaExecutorError("conflict");
      const storedTarget = typeof credential.credentialTarget === "string" ? credential.credentialTarget : undefined;
      assertSharedCredentialActive(
        owner,
        credential.credentialId,
        binding.credentialRevision,
        this.credentials,
        storedTarget,
      );
    } else if (binding.credentialRevision !== undefined) {
      throw new MediaExecutorError("conflict");
    }
    const current = await this.bind(owner, binding);
    if (
      current.revision !== binding.revision ||
      current.preset !== binding.preset ||
      current.presetVersion !== binding.presetVersion ||
      current.credentialRevision !== binding.credentialRevision ||
      current.model !== binding.model
    )
      throw new MediaExecutorError("conflict");
  }

  async submit(owner: string, binding: ExternalMediaBinding, id: string, prompt: string, signal: AbortSignal) {
    const { connection, provider, root, value } = await this.open(owner, binding);
    signal.throwIfAborted();
    const request: MediaRequest = { id, prompt, kind: binding.kind, model: binding.model };
    const result = await provider.submit(connection, request, signal);
    await this.confirm(root, value, result, binding.credentialRevision);
    return result;
  }

  async poll(owner: string, binding: ExternalMediaBinding, taskId: string, signal: AbortSignal) {
    const { connection, provider, root, value, confirmCurrent } = await resolveRecoveryConnection(
      owner,
      binding,
      signal,
      this.revisions,
      this.catalog,
      this.credentials,
    ).catch((error: unknown) => {
      if (
        error instanceof MediaExecutorError &&
        (error.code === "notFound" || error.code === "conflict" || error.code === "invalidInput")
      )
        throw new MediaExecutorError("stoppedLocally");
      throw error;
    });
    if (!provider.poll) throw new MediaExecutorError("invalidResult");
    const result = await provider.poll(connection, taskId, signal);
    await this.confirm(root, value, result, binding.credentialRevision, confirmCurrent);
    return result;
  }

  async cancel(owner: string, binding: ExternalMediaBinding, taskId: string, signal: AbortSignal) {
    const { connection, provider } = await resolveRecoveryConnection(
      owner,
      binding,
      signal,
      this.revisions,
      this.catalog,
      this.credentials,
    );
    return provider.cancel ? provider.cancel(connection, taskId, signal) : { state: "stoppedLocally" as const };
  }

  private async open(owner: string, binding: ExternalMediaBinding) {
    await this.assertBound(owner, binding);
    const { root, value } = await this.revisions.newest(owner, binding.executorId);
    if (!value?.enabled || value.revision !== binding.revision) throw new MediaExecutorError("conflict");
    const preset = this.catalog.findPreset(value.preset, value.presetVersion);
    if (!preset) throw new MediaExecutorError("versionUnavailable");
    const credential = await this.credentials.open(owner, value);
    const shared =
      typeof credential.credentialId === "string"
        ? await this.credentials.shared.resolve(owner, credential.credentialId, executorCredentialTarget(preset))
        : undefined;
    const baseUrl = this.catalog.endpoint(preset, shared ? shared.baseUrl : value.baseUrl);
    const apiKey = shared?.apiKey ?? credential.apiKey;
    if (shared?.keyRevision !== binding.credentialRevision) throw new MediaExecutorError("conflict");
    if (typeof apiKey !== "string" || (!shared && credential.baseUrl !== baseUrl))
      throw new MediaExecutorError("authentication");
    await this.assertBound(owner, binding);
    return { connection: { apiKey, baseUrl }, provider: this.catalog.provider(preset), root, value };
  }
}
