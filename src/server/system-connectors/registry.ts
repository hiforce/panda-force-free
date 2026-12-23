import { readProjectKey } from "./project-key.js";
import { agentCredentials } from "./git-agent.js";
import type {
  ConnectorCapability,
  ConnectorCatalog,
  ConnectorSettings,
  ConnectorView,
  ConnectorField,
} from "../../shared/connectors/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { CredentialEncryption, SecretEnvelope } from "../security/crypto/contracts.js";
import type { RecordStore, StoredRecord } from "../storage-records/contracts.js";
import { containerKey } from "./container-key.js";
import { ConnectorError } from "./errors.js";
import type { ConnectorPrincipal } from "./ports.js";
import type { InstalledConnectorType } from "./type-catalog.js";

export const connectorRecordKind = "system-connector";
const owner = "installation";
const key = (id: string) => connectorRecordKind + ":" + id;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
interface StoredConnector extends Omit<ConnectorView, "hasCredential" | "revision"> {
  credential: SecretEnvelope;
}
function id(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new ConnectorError("invalidInput");
  return value;
}
function revision(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new ConnectorError("invalidInput");
  return value;
}
function name(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 120 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
    throw new ConnectorError("invalidInput");
  return value.trim();
}
function admin(principal: ConnectorPrincipal) {
  if (!principal.administrator || !principal.owner) throw new ConnectorError("forbidden");
}
function binding(record: Pick<StoredConnector, "id" | "typeId">) {
  return { connectionId: record.id, connectorId: "system-" + record.typeId, ownerId: owner };
}
function decode(row: StoredRecord | null) {
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.data) as StoredConnector;
    if (
      row.kind !== connectorRecordKind ||
      row.owner !== owner ||
      key(id(parsed.id)) !== row.id ||
      !parsed.credential ||
      typeof parsed.typeId !== "string" ||
      typeof parsed.enabled !== "boolean" ||
      !isRecord(parsed.settings) ||
      !["unverified", "verified", "failed"].includes(parsed.verification)
    )
      throw new Error("Invalid connector record");
    return { row, record: parsed };
  } catch {
    throw new ConnectorError("unavailable");
  }
}
function view(row: StoredRecord, record: StoredConnector): ConnectorView {
  return {
    id: record.id,
    typeId: record.typeId,
    name: record.name,
    enabled: record.enabled,
    settings: { ...record.settings },
    verification: record.verification,
    ...(record.checkedAt !== undefined ? { checkedAt: record.checkedAt } : {}),
    revision: row.revision,
    hasCredential: true,
    ...(record.containerKeyFingerprint ? { containerKeyFingerprint: record.containerKeyFingerprint } : {}),
  };
}
function fields(
  input: unknown,
  definitions: ConnectorField[],
  settings: ConnectorSettings,
  group: ConnectorField["group"],
): ConnectorSettings {
  if (!isRecord(input)) throw new ConnectorError("invalidInput");
  const permitted = definitions.filter(
    (field) => field.group === group && (!field.when || settings[field.when.field] === field.when.equals),
  );
  if (Object.keys(input).some((key) => !permitted.some((field) => field.id === key)))
    throw new ConnectorError("invalidInput");
  const result: ConnectorSettings = Object.create(null);
  for (const field of permitted) {
    const value = input[field.id];
    if (typeof value !== "string" && value !== undefined) throw new ConnectorError("invalidInput");
    if (value === undefined || value === "") {
      if (field.required) throw new ConnectorError(group === "credentials" ? "credentialRequired" : "invalidInput");
      continue;
    }
    const limit =
      group === "credentials" && field.kind === "multiline" ? 32768 : group === "credentials" ? 16384 : 8192;
    if (
      value.length > limit ||
      value.includes("\0") ||
      (field.kind === "select" && !field.options?.some((option) => option.value === value))
    )
      throw new ConnectorError("invalidInput");
    result[field.id] = value;
  }
  return { ...result };
}
function parseSettings(input: unknown, definitions: ConnectorField[]) {
  // Conditional settings depend on an unconditional non-secret select; raw values are validated again.
  const values = isRecord(input)
    ? (Object.fromEntries(Object.entries(input).filter(([, value]) => typeof value === "string")) as ConnectorSettings)
    : {};
  return fields(input, definitions, values, "settings");
}

/** One revision-fenced encrypted record per installation-owned connector; no secrets leave registry views. */
export class SystemConnectorRegistry {
  private readonly types: ReadonlyMap<string, InstalledConnectorType>;
  constructor(
    private readonly store: RecordStore,
    private readonly cipher: CredentialEncryption,
    types: readonly InstalledConnectorType[],
    private readonly agentDirectory?: string,
  ) {
    this.types = new Map(types.map((type) => [type.view.id, type]));
    if (this.types.size !== types.length) throw new Error("Duplicate connector type");
  }
  private type(typeId: unknown) {
    const type = typeof typeId === "string" ? this.types.get(typeId) : undefined;
    if (!type) throw new ConnectorError("invalidInput");
    return type;
  }
  private async read(value: unknown) {
    const found = decode(await this.store.read(key(id(value))));
    if (!found) throw new ConnectorError("notFound");
    return found;
  }
  private async credentials(record: StoredConnector): Promise<ConnectorSettings> {
    const secret = await this.cipher.open(binding(record), record.credential);
    if (!record.containerKeyFingerprint && !secret.containerKeyFingerprint) return secret as ConnectorSettings;
    if (
      record.typeId !== "git-repository" ||
      record.settings.method !== "ssh" ||
      secret.containerKeyFingerprint !== record.containerKeyFingerprint
    )
      throw new ConnectorError("credentialRequired");
    return this.localCredentials(record.id, record.settings, record.containerKeyFingerprint);
  }
  private async localCredentials(id: string, settings: ConnectorSettings, fingerprint: string | undefined) {
    const pair = await containerKey(this.store, this.cipher, false, this.agentDirectory);
    if (!pair || pair.view.fingerprint !== fingerprint) throw new ConnectorError("credentialRequired");
    if ("socket" in pair) return agentCredentials(pair, id);
    return this.type("git-repository").adapter.normalizeCredentials(settings, { privateKey: pair.privateKey });
  }
  async gitPublicKey(principal: ConnectorPrincipal, create = false) {
    admin(principal);
    return (await containerKey(this.store, this.cipher, create, this.agentDirectory))?.view ?? null;
  }
  async catalog(principal: ConnectorPrincipal): Promise<ConnectorCatalog> {
    admin(principal);
    return {
      types: [...this.types.values()].map((type) => type.view),
      connections: (await this.store.list(connectorRecordKind, owner)).map((row) => {
        const entry = decode(row)!;
        return view(entry.row, entry.record);
      }),
    };
  }
  async save(principal: ConnectorPrincipal, input: unknown): Promise<ConnectorView> {
    admin(principal);
    if (
      !isRecord(input) ||
      Object.keys(input).some(
        (key) =>
          ![
            "id",
            "typeId",
            "revision",
            "name",
            "enabled",
            "settings",
            "credentials",
            "containerKeyFingerprint",
          ].includes(key),
      )
    )
      throw new ConnectorError("invalidInput");
    const instanceId = id(input.id),
      expected = revision(input.revision),
      label = name(input.name);
    if (typeof input.enabled !== "boolean") throw new ConnectorError("invalidInput");
    const type = this.type(input.typeId);
    const settings = parseSettings(
      type.adapter.normalizeSettings(parseSettings(input.settings, type.view.fields)),
      type.view.fields,
    );
    const existing = decode(await this.store.read(key(instanceId)));
    if ((existing?.row.revision ?? 0) !== expected || (existing && existing.record.typeId !== type.view.id))
      throw new ConnectorError("conflict");
    let credential = existing?.record.credential;
    const fingerprint = input.containerKeyFingerprint;
    if (fingerprint !== undefined) {
      if (
        typeof fingerprint !== "string" ||
        input.credentials !== undefined ||
        type.view.id !== "git-repository" ||
        settings.method !== "ssh" ||
        settings.repositoryScope !== undefined
      )
        throw new ConnectorError("invalidInput");
      const keyPair = await containerKey(this.store, this.cipher, false, this.agentDirectory);
      if (!keyPair || keyPair.view.fingerprint !== fingerprint) throw new ConnectorError("credentialRequired");
      const secret = { containerKeyFingerprint: fingerprint };
      credential = await this.cipher.seal(binding({ id: instanceId, typeId: type.view.id }), secret);
    } else if (input.credentials !== undefined) {
      const secret = type.adapter.normalizeCredentials(
        settings,
        fields(input.credentials, type.view.fields, settings, "credentials"),
      );
      credential = await this.cipher.seal(binding({ id: instanceId, typeId: type.view.id }), secret);
    } else if (
      !existing ||
      type.adapter.credentialScope(existing.record.settings) !== type.adapter.credentialScope(settings)
    )
      throw new ConnectorError("credentialRequired");
    if (!credential) throw new ConnectorError("credentialRequired");
    const changed =
      fingerprint !== undefined ||
      !existing ||
      input.credentials !== undefined ||
      JSON.stringify(existing.record.settings) !== JSON.stringify(settings);
    const containerKeyFingerprint =
      typeof fingerprint === "string"
        ? fingerprint
        : input.credentials === undefined
          ? existing?.record.containerKeyFingerprint
          : undefined;
    const record: StoredConnector = {
      ...(containerKeyFingerprint ? { containerKeyFingerprint } : {}),
      id: instanceId,
      typeId: type.view.id,
      name: label,
      enabled: input.enabled,
      settings,
      credential,
      verification: changed ? "unverified" : existing.record.verification,
      ...(!changed && existing.record.checkedAt ? { checkedAt: existing.record.checkedAt } : {}),
    };
    // The cipher may initialize its key outside a metadata transaction; recheck revision before committing.
    return this.store.transaction(async (tx) => {
      const previous = decode(await tx.get(key(instanceId)));
      if ((previous?.row.revision ?? 0) !== expected) throw new ConnectorError("conflict");
      const row: StoredRecord = {
        id: key(instanceId),
        kind: connectorRecordKind,
        owner,
        revision: expected + 1,
        data: JSON.stringify(record),
        updatedAt: Date.now(),
      };
      await tx.put(row, previous?.row.revision ?? null);
      return view(row, record);
    });
  }
  async test(principal: ConnectorPrincipal, value: unknown, expected: unknown): Promise<ConnectorView> {
    admin(principal);
    const { row, record } = await this.read(value);
    if (row.revision !== revision(expected)) throw new ConnectorError("conflict");
    const adapter = this.type(record.typeId).adapter;
    if (adapter.verifiesAtUse?.(record.settings, "project-git-checkout")) throw new ConnectorError("gitAddress");
    const credentials = await this.credentials(record);
    let verification: ConnectorView["verification"] = "verified";
    try {
      await adapter.test(record.settings, credentials, AbortSignal.timeout(15000));
    } catch {
      verification = "failed";
    }
    return this.store.transaction(async (tx) => {
      const current = decode(await tx.get(row.id));
      if (current?.row.revision !== row.revision) throw new ConnectorError("conflict");
      const updated: StoredConnector = { ...record, verification, checkedAt: Date.now() };
      const next = { ...row, revision: row.revision + 1, data: JSON.stringify(updated), updatedAt: Date.now() };
      await tx.put(next, row.revision);
      return view(next, updated);
    });
  }
  async setEnabled(principal: ConnectorPrincipal, value: unknown, expected: unknown, enabled: unknown) {
    admin(principal);
    const instanceId = id(value),
      rev = revision(expected);
    if (typeof enabled !== "boolean") throw new ConnectorError("invalidInput");
    return this.store.transaction(async (tx) => {
      const current = decode(await tx.get(key(instanceId)));
      if (!current) throw new ConnectorError("notFound");
      if (current.row.revision !== rev) throw new ConnectorError("conflict");
      const record = { ...current.record, enabled };
      const row = { ...current.row, revision: rev + 1, data: JSON.stringify(record), updatedAt: Date.now() };
      await tx.put(row, rev);
      return view(row, record);
    });
  }
  async remove(principal: ConnectorPrincipal, value: unknown, expected: unknown) {
    admin(principal);
    const instanceId = id(value),
      rev = revision(expected);
    await this.store.transaction(async (tx) => {
      const previous = decode(await tx.get(key(instanceId)));
      if (!previous) throw new ConnectorError("notFound");
      if (previous.row.revision !== rev) throw new ConnectorError("conflict");
      await tx.remove(previous.row.id, rev);
    });
  }
  async listByCapability(principal: ConnectorPrincipal, capability: ConnectorCapability): Promise<ConnectorView[]> {
    admin(principal);
    return (await this.store.list(connectorRecordKind, owner))
      .map((row) => decode(row)!)
      .filter(({ record }) => {
        const type = this.types.get(record.typeId);
        return Boolean(
          type && typeSupportsCapability(type, capability) && record.enabled && ready(type, record, capability),
        );
      })
      .map(({ row, record }) => view(row, record));
  }
  /** Internal execution port by capability; allows multiple reviewed connector types per protocol. */
  async resolveByCapability(
    principal: ConnectorPrincipal,
    value: unknown,
    capability: ConnectorCapability,
    expectedRevision?: number,
  ) {
    admin(principal);
    if (capability === "project-git-checkout" && typeof value === "string" && value.startsWith("local-ssh:")) {
      const type = this.type("git-repository");
      if (!typeSupportsCapability(type, capability)) throw new ConnectorError("forbidden");
      const configuration = await projectKeyView(this.store, type, value, expectedRevision);
      return {
        configuration,
        credentials: await this.localCredentials(value, configuration.settings, configuration.containerKeyFingerprint),
      };
    }
    const { row, record } = await this.read(value);
    const type = this.types.get(record.typeId);
    if (!type || !typeSupportsCapability(type, capability)) throw new ConnectorError("invalidInput");
    if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new ConnectorError("conflict");
    if (!record.enabled) throw new ConnectorError("disabled");
    if (!ready(type, record, capability)) throw new ConnectorError("unverified");
    type.adapter.normalizeSettings(record.settings);
    return {
      configuration: view(row, record),
      credentials: await this.credentials(record),
    };
  }
  /** Internal execution port only. Callers must additionally authorize their workspace and operation. */
  async resolveForUse(principal: ConnectorPrincipal, value: unknown, typeId: string, expectedRevision?: number) {
    admin(principal);
    const { row, record } = await this.read(value);
    if (record.typeId !== typeId) throw new ConnectorError("invalidInput");
    if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new ConnectorError("conflict");
    if (!record.enabled) throw new ConnectorError("disabled");
    if (record.verification !== "verified") throw new ConnectorError("unverified");
    this.type(record.typeId).adapter.normalizeSettings(record.settings);
    return {
      configuration: view(row, record),
      credentials: await this.credentials(record),
    };
  }
}

async function projectKeyView(store: RecordStore, type: InstalledConnectorType, id: string, expectedRevision?: number) {
  if (expectedRevision !== undefined && expectedRevision !== 1) throw new ConnectorError("conflict");
  const { repository, hostKey, fingerprint, identityPin } = await readProjectKey(store, id);
  const settings = type.adapter.normalizeSettings({ method: "ssh", repository, hostKey, fingerprint });
  const configuration: ConnectorView = {
    id,
    name: repository,
    typeId: "git-repository",
    settings,
    revision: 1,
    enabled: true,
    containerKeyFingerprint: identityPin,
    hasCredential: true,
    verification: "unverified",
  };
  return configuration;
}

function typeSupportsCapability(type: InstalledConnectorType, capability: ConnectorCapability): boolean {
  if (type.view.capabilities !== undefined) return type.view.capabilities.includes(capability);
  if (!type.adapter.capabilities?.includes(capability)) return false;
  if (capability === "project-git-checkout") return Boolean(type.view.actions?.includes("checkout-project-code"));
  return true;
}
function ready(type: InstalledConnectorType, record: StoredConnector, capability: ConnectorCapability) {
  return (
    record.verification === "verified" ||
    (record.verification === "unverified" && type.adapter.verifiesAtUse?.(record.settings, capability) === true)
  );
}
