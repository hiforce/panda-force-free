import { createHash, randomUUID } from "node:crypto";
import {
  HarnessError,
  type HarnessProfileView,
  type HarnessRuntime,
  type HarnessRuntimeView,
} from "../../shared/harness/contracts.js";
import { isRuntimeCreationOperationId, type RuntimeCreationReceipt } from "../../shared/harness/runtime-creation.js";
import { stableJson } from "../../shared/stable-json.js";
import type { HarnessAgentInfo, HarnessMetadata, HarnessMetadataTransaction } from "./ports.js";
import { decode, save } from "./records.js";

export interface RuntimeSettings {
  id?: string;
  revision?: number;
  name: string;
  profileId: string;
  modelConnectorId?: string;
  enabled: boolean;
  botEnabled?: boolean;
  creationEnabled?: boolean;
  creationImageUnderstanding?: boolean;
  defaultModel: string | null;
  defaultEffort: string | null;
  access: HarnessRuntime["access"];
  makeDefault?: boolean;
}

export interface Defaults {
  runtimeId: string;
  revision: number;
}
export const runtimeKey = (id: string) => `runtime:${id}`;
const receiptKind = "runtime-creation";
const hash = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");

export function runtimeCreationScope(owner: string) {
  return hash([receiptKind, owner]);
}

interface CreationRequest {
  owner: string;
  operationId: string;
}
interface CreationIntent extends CreationRequest {
  key: string;
  digest: string;
}
interface StoredCreationReceipt extends RuntimeCreationReceipt {
  digest: string;
}

function creationIntent({ owner, operationId }: CreationRequest, input: RuntimeSettings): CreationIntent {
  if (!isRuntimeCreationOperationId(operationId) || input.id || (input.revision ?? 0) !== 0)
    throw new HarnessError("invalidInput");
  const normalizedId = operationId.toLowerCase();
  return {
    owner,
    operationId: normalizedId,
    key: `${receiptKind}:${hash([owner, normalizedId])}`,
    digest: hash({
      name: input.name.trim(),
      profileId: input.profileId,
      modelConnectorId: input.modelConnectorId,
      enabled: input.enabled,
      botEnabled: input.botEnabled ?? true,
      ...(input.creationEnabled === undefined ? {} : { creationEnabled: input.creationEnabled }),
      ...(input.creationImageUnderstanding === undefined
        ? {}
        : { creationImageUnderstanding: input.creationImageUnderstanding }),
      defaultModel: input.defaultModel,
      defaultEffort: input.defaultEffort,
      access: input.access,
      makeDefault: input.makeDefault === true,
    }),
  };
}

async function replay(
  tx: HarnessMetadataTransaction,
  intent: CreationIntent,
): Promise<RuntimeCreationReceipt | undefined> {
  const record = await tx.get(intent.key);
  if (!record) return;
  if (record.kind !== receiptKind || record.owner !== intent.owner) throw new HarnessError("historyCorrupt", 503);
  const saved = decode<StoredCreationReceipt>(record);
  if (
    !saved ||
    saved.operationId !== intent.operationId ||
    !isRuntimeCreationOperationId(saved.runtimeId) ||
    saved.revision !== 1 ||
    typeof saved.digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(saved.digest)
  )
    throw new HarnessError("historyCorrupt", 503);
  if (saved.digest !== intent.digest) throw new HarnessError("creationRequestConflict", 409);
  return { operationId: saved.operationId, runtimeId: saved.runtimeId, revision: saved.revision };
}

function validateRuntimeSettings(input: RuntimeSettings, id: string) {
  if (
    !input.name.trim() ||
    input.name.length > 80 ||
    input.access !== "administrators" ||
    typeof input.enabled !== "boolean" ||
    (input.botEnabled !== undefined && typeof input.botEnabled !== "boolean") ||
    (input.creationEnabled !== undefined && typeof input.creationEnabled !== "boolean") ||
    (input.creationImageUnderstanding !== undefined && typeof input.creationImageUnderstanding !== "boolean") ||
    !/^[a-zA-Z0-9-]{1,64}$/.test(id)
  )
    throw new HarnessError("invalidInput");
}

function validateDefaultModel(input: RuntimeSettings, models: HarnessRuntimeView["models"]) {
  const model = models.find((entry) => entry.id === input.defaultModel);
  if (
    input.defaultModel &&
    (!model || (input.defaultEffort && !model.efforts.some((effort) => effort.id === input.defaultEffort)))
  )
    throw new HarnessError("invalidInput");
  if (input.defaultEffort && !input.defaultModel) throw new HarnessError("invalidInput");
}

export function configuredRuntime(
  id: string,
  input: RuntimeSettings,
  profile: HarnessProfileView,
  previous: HarnessRuntime | null,
  connectorScope?: string,
): HarnessRuntime {
  const now = Date.now();
  return {
    id,
    name: input.name.trim(),
    profileId: profile.id,
    kind: profile.kind,
    ...(input.modelConnectorId && connectorScope
      ? { modelConnectorId: input.modelConnectorId, modelConnectorScope: connectorScope }
      : {}),
    enabled: input.enabled,
    botEnabled: input.botEnabled ?? previous?.botEnabled ?? true,
    ...(input.creationEnabled === undefined && previous?.creationEnabled === undefined
      ? {}
      : { creationEnabled: input.creationEnabled ?? previous?.creationEnabled }),
    ...(input.creationImageUnderstanding === undefined && previous?.creationImageUnderstanding === undefined
      ? {}
      : { creationImageUnderstanding: input.creationImageUnderstanding ?? previous?.creationImageUnderstanding }),
    defaultModel: input.defaultModel,
    defaultEffort: input.defaultEffort,
    access: input.access,
    revision: (previous?.revision ?? 0) + 1,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
}

interface RuntimeConfiguration {
  metadata: HarnessMetadata;
  profiles: ReadonlyMap<string, HarnessProfileView & { prepareRuntime?(): Promise<void> }>;
  observe(id: string, revision: number): HarnessAgentInfo | undefined;
  supportsCreation?(profileId: string): boolean;
  connectorScope?(id: string, protocol: NonNullable<HarnessProfileView["modelConnectorProtocol"]>): Promise<string>;
}
type ConfigurationOutcome =
  | { kind: "replay"; receipt: RuntimeCreationReceipt }
  | { kind: "written"; id: string; revision: number; observation?: HarnessAgentInfo; receipt?: RuntimeCreationReceipt };

/** A successful creation reserves its receipt in the same native transaction as the runtime and defaults. */
export async function writeRuntimeSettings(
  { metadata, profiles, observe, connectorScope, supportsCreation }: RuntimeConfiguration,
  input: RuntimeSettings,
  request?: CreationRequest,
) {
  const id = input.id || randomUUID();
  const revision = input.revision ?? 0;
  const legacyProfile = request ? undefined : profiles.get(input.profileId);
  if (!request) {
    if (!legacyProfile) throw new HarnessError("invalidInput");
    validateRuntimeSettings(input, id);
  }
  const intent = request ? creationIntent(request, input) : undefined;
  let newBinding: string | undefined;
  const selected = profiles.get(input.profileId);
  if (!input.id && selected?.prepareRuntime && (!intent || !(await metadata.read(intent.key)))) {
    validateRuntimeSettings(input, id);
    await selected.prepareRuntime();
  }
  if (!input.id && selected?.modelConnectorProtocol && input.modelConnectorId && connectorScope) {
    // A replay must remain recoverable even if its connector was later revoked.
    if (!intent || !(await metadata.read(intent.key)))
      newBinding = await connectorScope(input.modelConnectorId, selected.modelConnectorProtocol);
  }
  return metadata.transaction<ConfigurationOutcome>(async (tx) => {
    const received = intent && (await replay(tx, intent));
    if (received) return { kind: "replay", receipt: received };
    const profile = legacyProfile ?? profiles.get(input.profileId);
    if (!profile) throw new HarnessError("invalidInput");
    if (intent) validateRuntimeSettings(input, id);
    if (input.creationEnabled === true && supportsCreation && !supportsCreation(profile.id))
      throw new HarnessError("capabilityUnavailable", 409);
    const previous = decode<HarnessRuntime>(await tx.get(runtimeKey(id)));
    if (previous?.archivedAt) throw new HarnessError("notFound", 404);
    if ((previous?.revision ?? 0) !== revision || (previous && previous.profileId !== profile.id))
      throw new HarnessError("conflict", 409);
    if (previous && previous.modelConnectorId !== input.modelConnectorId) throw new HarnessError("conflict", 409);
    if (!!profile.modelConnectorProtocol !== !!input.modelConnectorId) throw new HarnessError("invalidInput");
    // Connector identity cannot be retargeted underneath prior native threads. The caller validates
    // the new binding before entering this metadata transaction (both registries share a store).
    const modelScope = previous?.modelConnectorScope ?? newBinding;
    if (input.modelConnectorId && !modelScope) throw new HarnessError("invalidInput");
    const observation = observe(id, revision);
    validateDefaultModel(input, observation?.models ?? []);
    const defaults = decode<Defaults>(await tx.get("defaults"))!;
    if (!input.enabled && (defaults.runtimeId === id || input.makeDefault)) throw new HarnessError("conflict", 409);
    const runtime = configuredRuntime(id, input, profile, previous, modelScope);
    await save(tx, runtimeKey(id), "runtime", "application", runtime);
    if (input.makeDefault) defaults.runtimeId = id;
    defaults.revision++;
    await save(tx, "defaults", "defaults", "application", defaults);
    const receipt = intent ? { operationId: intent.operationId, runtimeId: id, revision: runtime.revision } : undefined;
    if (intent && receipt) await save(tx, intent.key, receiptKind, intent.owner, { ...receipt, digest: intent.digest });
    return { kind: "written", id, revision: runtime.revision, observation, receipt };
  });
}
