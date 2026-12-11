import {
  executorCredentialTarget,
  type CreationMediaExecutor,
  type CreationMediaPreset,
} from "../../../../shared/creation/media-executors.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import { creationInteger, creationRecord, creationText, creationUuid } from "../../validation.js";
import { executorApiKey, type MediaExecutorCredentials } from "./credentials.js";
import { normalizeBaseUrl, type MediaExecutorCatalog } from "./executor-catalog.js";
import type { MediaExecutorRevisions, StoredExecutor } from "./executor-revisions.js";

function executorRecord(executor: StoredExecutor, model?: string, credentialId?: string): CreationMediaExecutor {
  const { id, name, preset, presetVersion, kind, revision, status } = executor;
  return {
    id,
    name,
    preset,
    presetVersion,
    kind,
    ...(model ? { model } : {}),
    ...(credentialId ? { credentialId } : {}),
    revision,
    status,
  };
}

function nextAuthGeneration(
  previous: Record<string, unknown> | undefined,
  previousRevision: number,
  nextRevision: number,
  input: { credentialId?: string; apiKey: string; baseUrl: string },
) {
  if (!previous) return nextRevision;
  const previousGen = previous.authGeneration;
  // Legacy records lack authGeneration; re-entering the current format always starts a fresh revision-anchored epoch
  // so no prior rollback A -> B -> A sequence can ever collide with an earlier epoch.
  if (
    typeof previousGen !== "number" ||
    !Number.isSafeInteger(previousGen) ||
    previousGen < 1 ||
    previousGen > previousRevision
  )
    return nextRevision;
  const previousCredentialId = typeof previous.credentialId === "string" ? previous.credentialId : undefined;
  // For shared credentials, key rotation is fenced by live keyRevision; keep authGeneration while the same credentialId stays linked.
  const sameCredential =
    input.credentialId !== undefined
      ? previousCredentialId === input.credentialId
      : previousCredentialId === undefined && previous.apiKey === input.apiKey && previous.baseUrl === input.baseUrl;
  return sameCredential ? previousGen : nextRevision;
}

function matchesRetry(
  value: StoredExecutor | undefined,
  previous: Record<string, unknown> | undefined,
  input: {
    revision: number;
    presetVersion: number;
    name: string;
    model?: string;
    credentialId?: string;
    apiKey: string;
    baseUrl: string;
  },
) {
  const previousModel = typeof previous?.model === "string" ? previous.model : undefined;
  const previousCredentialId = typeof previous?.credentialId === "string" ? previous.credentialId : undefined;
  return (
    value?.revision === input.revision + 1 &&
    value.presetVersion === input.presetVersion &&
    value.name === input.name &&
    previousModel === input.model &&
    previousCredentialId === input.credentialId &&
    (input.credentialId !== undefined || (previous?.apiKey === input.apiKey && previous?.baseUrl === input.baseUrl))
  );
}
export class MediaExecutorConfiguration {
  constructor(
    private readonly revisions: MediaExecutorRevisions,
    private readonly catalog: MediaExecutorCatalog,
    private readonly credentials: MediaExecutorCredentials,
  ) {}

  private async view(owner: string, root: string, value: StoredExecutor) {
    const credential = await this.credentials.open(owner, value).catch(() => undefined);
    const model = typeof credential?.model === "string" ? credential.model : undefined;
    const credentialId = typeof credential?.credentialId === "string" ? credential.credentialId : undefined;
    const executor = executorRecord(value, model, credentialId);
    let preset;
    try {
      preset = this.catalog.preset(value.preset, value.presetVersion);
      if (!(await this.catalog.cli.available(preset.id, preset.version)))
        throw new MediaExecutorError("versionUnavailable");
    } catch {
      executor.versionUnavailable = true;
      executor.status = "unverified";
      return executor;
    }
    let keyRevision: number | undefined;
    try {
      if (!credential) throw new MediaExecutorError("authentication");
      const chosen = model ?? preset.models[0]?.id;
      if (!chosen || !preset.models.some((item) => item.id === chosen)) throw new MediaExecutorError("invalidInput");
      if (credentialId) {
        const active = this.credentials.shared.metadata(owner, credentialId, executorCredentialTarget(preset));
        this.catalog.endpoint(preset, active.baseUrl);
        keyRevision = active.keyRevision;
        if (keyRevision !== credential.keyRevision) executor.status = "unverified";
      } else {
        const baseUrl = this.catalog.endpoint(preset, value.baseUrl);
        if (typeof credential.apiKey !== "string" || credential.baseUrl !== baseUrl)
          throw new MediaExecutorError("authentication");
      }
    } catch {
      executor.credentialUnavailable = true;
      executor.status = "unverified";
    }
    if (
      !executor.credentialUnavailable &&
      !executor.versionUnavailable &&
      executor.status === "unverified" &&
      (await this.revisions.isConfirmed(root, value.revision, keyRevision))
    )
      executor.status = "connected";
    return executor;
  }

  async list(owner: string) {
    const records = await this.revisions.list(owner);
    const executors = await Promise.all(
      records.flatMap(({ root, value }) => (value?.enabled ? [this.view(owner, root, value)] : [])),
    );
    const presets = await this.catalog.visible();
    const visibleKeys = new Set(presets.map(({ id, version }) => `${id}@${version}`));
    const retained = new Map<string, CreationMediaPreset>();
    for (const executor of executors) {
      if (executor.versionUnavailable) continue;
      const key = `${executor.preset}@${executor.presetVersion}`;
      if (visibleKeys.has(key) || retained.has(key)) continue;
      const bound = this.catalog.findPreset(executor.preset, executor.presetVersion);
      if (bound) retained.set(key, this.catalog.projection(bound));
    }
    return {
      presets,
      ...(retained.size ? { retainedPresets: [...retained.values()] } : {}),
      executors,
      credentials: this.credentials.shared.list(owner),
    };
  }

  async saveCredential(owner: string, input: unknown) {
    const row = creationRecord(input, ["id", "target", "name", "apiKey", "baseUrl", "revision"]);
    const id = creationUuid(row.id);
    const target = creationText(row.target, 64);
    const name = creationText(row.name, 80).trim();
    const revision = creationInteger(row.revision);
    if (!name) throw new MediaExecutorError("invalidInput");
    const presets = this.catalog.presets.filter((preset) => executorCredentialTarget(preset) === target);
    if (
      !presets.length ||
      !(await Promise.all(presets.map((preset) => this.catalog.cli.available(preset.id, preset.version)))).some(Boolean)
    )
      throw new MediaExecutorError("notFound");
    const baseUrl =
      row.baseUrl === undefined || row.baseUrl === "" ? undefined : normalizeBaseUrl(creationText(row.baseUrl, 2048));
    if (baseUrl && !presets.some((preset) => !preset.fixedEndpoint && this.catalog.acceptsEndpoint(preset, baseUrl)))
      throw new MediaExecutorError("invalidInput");
    const apiKey = row.apiKey === undefined ? undefined : executorApiKey(creationText(row.apiKey, 4096));
    return this.credentials.shared.save(owner, { id, target, name, revision, baseUrl, apiKey });
  }

  async removeCredential(owner: string, id: string, revision: number) {
    this.credentials.shared.remove(owner, id, revision);
  }

  async save(owner: string, input: unknown) {
    const row = creationRecord(input, [
      "id",
      "preset",
      "model",
      "name",
      "baseUrl",
      "apiKey",
      "credentialId",
      "revision",
    ]);
    const id = creationUuid(row.id),
      revision = creationInteger(row.revision);
    const preset = this.catalog.preset(creationText(row.preset, 64));
    if (!(await this.catalog.cli.available(preset.id, preset.version))) throw new MediaExecutorError("notFound");
    const { root, value } = await this.revisions.newest(owner, id, preset.kind);
    if (value && (!value.enabled || value.preset !== preset.id || value.revision > revision + 1))
      throw new MediaExecutorError("conflict");
    const previous = value ? await this.credentials.open(owner, value) : undefined;
    const previousCredentialId = typeof previous?.credentialId === "string" ? previous.credentialId : undefined;
    if (row.apiKey !== undefined && (row.credentialId !== undefined || previousCredentialId))
      throw new MediaExecutorError("invalidInput");
    const credentialId = row.credentialId === undefined ? previousCredentialId : creationUuid(row.credentialId);
    if (credentialId && row.baseUrl !== undefined) throw new MediaExecutorError("invalidInput");
    const target = executorCredentialTarget(preset);
    const shared = credentialId ? await this.credentials.shared.resolve(owner, credentialId, target) : undefined;
    const baseUrl = this.catalog.endpoint(preset, credentialId ? shared?.baseUrl : row.baseUrl || value?.baseUrl);
    const secret = shared?.apiKey ?? row.apiKey ?? previous?.apiKey;
    const apiKey = executorApiKey(creationText(secret, 4096));
    const previousModel = typeof previous?.model === "string" ? previous.model : undefined;
    const model = row.model === undefined ? previousModel : creationText(row.model, 128);
    const option = preset.models.find((entry) => entry.id === model);
    if (model !== undefined && !option) throw new MediaExecutorError("invalidInput");
    const name = creationText(row.name || option?.name || preset.name, 80).trim();
    if (!name) throw new MediaExecutorError("invalidInput");
    if (
      matchesRetry(value, previous, {
        revision,
        presetVersion: preset.version,
        name,
        model,
        credentialId,
        apiKey,
        baseUrl,
      })
    )
      return this.view(owner, root, value!);
    if ((value?.revision ?? 0) !== revision) throw new MediaExecutorError("conflict");
    const status = await this.catalog.provider(preset).check({ baseUrl, apiKey }, AbortSignal.timeout(15000), model);
    const authGeneration = nextAuthGeneration(previous, revision, revision + 1, {
      credentialId,
      apiKey,
      baseUrl,
    });
    const envelope = await this.credentials.seal(owner, id, preset.id, {
      ...(credentialId
        ? { credentialId, credentialTarget: target, keyRevision: shared!.keyRevision }
        : { apiKey, baseUrl }),
      ...(model ? { model } : {}),
      authGeneration,
    });
    if (
      credentialId &&
      this.credentials.shared.metadata(owner, credentialId, target).keyRevision !== shared!.keyRevision
    )
      throw new MediaExecutorError("conflict");
    const saved = {
      id,
      name,
      preset: preset.id,
      presetVersion: preset.version,
      kind: preset.kind,
      revision: revision + 1,
      enabled: true,
      status,
      baseUrl,
      envelope,
    };
    if (!value) await this.revisions.reserveStore(owner, id, preset.kind);
    await this.revisions.append(root, saved);
    return executorRecord(saved, model, credentialId);
  }

  async remove(owner: string, id: string, revision: number) {
    const { root, value } = await this.revisions.newest(owner, id);
    if (!value?.enabled) throw new MediaExecutorError("notFound");
    if (value.revision !== revision) throw new MediaExecutorError("conflict");
    await this.revisions.append(root, { ...value, revision: revision + 1, enabled: false });
  }
}
