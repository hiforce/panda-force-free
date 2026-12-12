import { createHash } from "node:crypto";
import {
  defaultStorageProviderDescriptor,
  isObjectStorageConnection,
  registeredStorageId,
  type RegisteredObjectStorageConnection,
  type RegisteredStorageConnection,
  type StorageProviderType,
} from "../../shared/storage/connection-catalog.js";
import { stableJson } from "../../shared/stable-json.js";
import { CredentialCipher } from "../security/crypto/cipher.js";
import type { SecretEnvelope } from "../security/crypto/contracts.js";
import type { OriginalStorageConfiguration, RegisteredObjectTarget } from "./configuration.js";
import { ObjectStorageError } from "./contracts.js";
import type { PrivateStorageFiles } from "./private-files.js";
import {
  defaultStorageProtocolAdapters,
  descriptorPresentation,
  enforceBrowserSessionCapabilities,
  findStorageProviderType,
  openObjectTargetBrowserSession,
  parseRegistrationFields,
  providerSupportsCapability,
  type StorageBrowserRuntime,
  type StorageBrowserSession,
  type StorageOAuthConsentPort,
  type StorageProtocolAdapter,
} from "./protocol-adapters.js";
import { PrivateS3Client, type S3Transport } from "./s3.js";
import { storageCredentials, storageInteger, storageOperationId, storageRecord } from "./config-codec.js";
import { storageSha256 } from "./sigv4.js";

export function invalidRegistration(): never {
  throw new ObjectStorageError("storageInvalidConfiguration");
}
export const registrationFields = parseRegistrationFields;

interface RecordFile {
  schema: 1;
  connection: RegisteredStorageConnection;
  proof: string;
  secret: SecretEnvelope;
}
interface KeyVersion {
  schema: 1;
  revision: number;
  operationId: string;
  proof: string;
  secret: SecretEnvelope;
}
const keyGeneration = (revision: number) => String(storageInteger(revision, 1)).padStart(10, "0") + ".json";
const connectionPath = (id: string) => ["registered-connections", id + ".json"];
const keyDirectory = (id: string) => ["registered-connection-keys", id];

async function readRegisteredRecord(files: PrivateStorageFiles, id: string): Promise<RecordFile | null> {
  if (!registeredStorageId.test(id)) return invalidRegistration();
  const record = (await files.read(connectionPath(id))) as RecordFile | null;
  if (!record) return null;
  if (record.schema !== 1 || record.connection?.id !== id || !record.secret)
    throw new ObjectStorageError("storageIntegrity");
  return record;
}

async function resolveRegisteredS3Target(
  registration: StorageRegistration,
  id: string,
  capability: "object-read-write" | "browse",
  readKey: (id: string, initial: SecretEnvelope) => Promise<{ revision: number; secret: SecretEnvelope }>,
  transport?: S3Transport,
): Promise<RegisteredObjectTarget | null> {
  const record = await readRegisteredRecord(registration.files, id);
  if (
    !record ||
    !isObjectStorageConnection(record.connection) ||
    !providerSupportsCapability(registration.providers, record.connection, capability)
  )
    return null;
  const { connection } = record;
  const key = await readKey(id, record.secret);
  const credentials = storageCredentials(
    await registration.cipher.open(registration.binding(id, connection.provider), key.secret),
  );
  const { endpoint, bucket, region, prefix, forcePathStyle } = connection;
  const profile = { id, endpoint, bucket, region, prefix, forcePathStyle };
  return {
    profile,
    digest: storageSha256(stableJson(profile)),
    credentialRevision: key.revision,
    client: new PrivateS3Client(profile, credentials, transport),
  };
}

function validateStorageAdapters(
  providers: readonly StorageProviderType[],
  adapters: ReadonlyMap<string, StorageProtocolAdapter>,
) {
  for (const type of providers) {
    const adapter = adapters.get(type.adapter);
    if (
      !adapter ||
      adapter.id !== type.adapter ||
      type.capabilities.some((cap) => !adapter.capabilities.includes(cap)) ||
      (type.capabilities.includes("browse") && !adapter.openBrowser) ||
      (type.capabilities.includes("direct-registration") && !adapter.register) ||
      (type.capabilities.includes("oauth-consent") && !adapter.beginOAuth)
    )
      invalidRegistration();
  }
}
function legacyProvider(providers: readonly StorageProviderType[]) {
  return findStorageProviderType(providers, "s3") ?? defaultStorageProviderDescriptor("s3");
}
async function legacyBrowser(
  original: OriginalStorageConfiguration,
  providers: readonly StorageProviderType[],
  id: string,
) {
  if (!legacyProvider(providers)?.capabilities.includes("browse")) return null;
  const connection = (await original.read()).profiles.find((profile) => profile.id === id);
  if (!connection) return null;
  return enforceBrowserSessionCapabilities(
    openObjectTargetBrowserSession(
      "s3",
      connection.label,
      await original.client(id),
      descriptorPresentation(legacyProvider(providers)),
    ),
    { allowDownload: legacyProvider(providers)?.capabilities.includes("download") === true, allowExternalLinks: false },
  );
}

export class StorageRegistration {
  readonly cipher: CredentialCipher;
  private readonly adapters: ReadonlyMap<string, StorageProtocolAdapter>;
  constructor(
    readonly files: PrivateStorageFiles,
    private readonly original: OriginalStorageConfiguration,
    readonly providers: readonly StorageProviderType[],
    protocolAdapters?: ReadonlyMap<string, StorageProtocolAdapter>,
  ) {
    this.adapters = defaultStorageProtocolAdapters(protocolAdapters);
    validateStorageAdapters(providers, this.adapters);
    this.cipher = new CredentialCipher({
      load: async () => {
        const bytes = Buffer.from(await files.scope("panda-force.storage-connections.encryption.v1"), "hex");
        return { id: createHash("sha256").update(bytes).digest("hex").slice(0, 16), bytes };
      },
    });
  }

  providerIds() {
    return this.providers.map(({ id }) => id);
  }
  providerType(provider: unknown) {
    const type = typeof provider === "string" ? this.providers.find(({ id }) => id === provider) : undefined;
    if (!type) return invalidRegistration();
    return type;
  }
  binding(id: string, provider: string) {
    return { connectionId: id, connectorId: "storage-" + provider, ownerId: "installation" };
  }
  private async rotatableObject(
    id: string,
  ): Promise<(RecordFile & { connection: RegisteredObjectStorageConnection }) | null> {
    const record = await readRegisteredRecord(this.files, id);
    if (
      !record ||
      !isObjectStorageConnection(record.connection) ||
      !providerSupportsCapability(this.providers, record.connection, "credential-rotation")
    )
      return null;
    return { ...record, connection: record.connection };
  }
  private async currentKey(id: string, initial: SecretEnvelope) {
    const directory = keyDirectory(id),
      name = (await this.files.list(directory)).filter((entry) => /^\d{10}\.json$/.test(entry)).at(-1);
    if (!name) return { revision: 1, secret: initial };
    const record = (await this.files.read([...directory, name])) as KeyVersion | null;
    if (!record || record.schema !== 1 || keyGeneration(record.revision) !== name || !record.secret)
      throw new ObjectStorageError("storageIntegrity");
    return record;
  }
  async browseConnection(id: string) {
    if (!registeredStorageId.test(id)) {
      if (!legacyProvider(this.providers)?.capabilities.includes("browse")) return null;
      const connection = (await this.original.read()).profiles.find((profile) => profile.id === id);
      return connection
        ? { provider: "s3" as const, name: connection.label, target: await this.original.client(id) }
        : null;
    }
    const record = await readRegisteredRecord(this.files, id);
    if (!record || !providerSupportsCapability(this.providers, record.connection, "browse")) return null;
    const { connection, secret } = record;
    if (!isObjectStorageConnection(connection)) {
      return { ...connection, secret: await this.cipher.open(this.binding(id, connection.provider), secret) };
    }
    const target = await resolveRegisteredS3Target(this, id, "browse", (keyId, init) => this.currentKey(keyId, init));
    return target ? { provider: connection.provider, name: connection.name, target } : null;
  }

  async openBrowser(
    id: string,
    signal: AbortSignal,
    runtime: StorageBrowserRuntime,
  ): Promise<StorageBrowserSession | null> {
    if (!registeredStorageId.test(id)) return legacyBrowser(this.original, this.providers, id);
    const record = await readRegisteredRecord(this.files, id);
    const type = record ? findStorageProviderType(this.providers, record.connection.provider) : undefined;
    if (!record || !type || !providerSupportsCapability(this.providers, record.connection, "browse")) return null;
    const { connection, secret } = record;
    const adapter = this.adapters.get(type.adapter);
    const session = adapter?.openBrowser
      ? await adapter.openBrowser({
          type,
          connection,
          readSecret: () => this.cipher.open(this.binding(id, connection.provider), secret),
          objectTarget: () => this.objectTarget(id),
          browseObjectTarget: () =>
            resolveRegisteredS3Target(
              this,
              id,
              "browse",
              (keyId, init) => this.currentKey(keyId, init),
              runtime?.send ? (url, init) => runtime.send(url, init) : undefined,
            ),
          signal,
          runtime,
        })
      : null;
    if (!session) return null;
    return enforceBrowserSessionCapabilities(session, {
      allowDownload: providerSupportsCapability(this.providers, connection, "download"),
      allowExternalLinks: providerSupportsCapability(this.providers, connection, "external-links"),
    });
  }

  async objectTarget(id: string): Promise<RegisteredObjectTarget | null> {
    return resolveRegisteredS3Target(this, id, "object-read-write", (keyId, init) => this.currentKey(keyId, init));
  }

  async rotateObject(value: unknown) {
    const input = storageRecord(value, ["action", "id", "operationId", "credentialRevision", "credentials"]);
    const id = typeof input.id === "string" ? input.id : invalidRegistration(),
      revision = storageInteger(input.credentialRevision, 1),
      operationId = storageOperationId(input.operationId),
      credentials = storageCredentials(input.credentials),
      row = await this.rotatableObject(id);
    if (!row) return invalidRegistration();
    const proof = await this.files.scope(stableJson([id, operationId, revision, credentials])),
      path = [...keyDirectory(id), keyGeneration(revision + 1)];
    const receipt = () => this.files.read(path) as Promise<KeyVersion | null>;
    const previous = await receipt();
    if (previous?.schema === 1 && previous.proof === proof) return;
    if (previous || (await this.currentKey(id, row.secret)).revision !== revision)
      throw new ObjectStorageError("storageConflict");
    const record: KeyVersion = {
      schema: 1,
      revision: revision + 1,
      operationId,
      proof,
      secret: await this.cipher.seal(this.binding(id, row.connection.provider), { ...credentials }),
    };
    if (!(await this.files.writeOnce(path, record)) && (await receipt())?.proof !== proof)
      throw new ObjectStorageError("storageConflict");
  }

  async list(): Promise<RegisteredStorageConnection[]> {
    const legacy = await this.original.read();
    const originals = legacy.profiles.map(
      ({
        id,
        label,
        endpoint,
        bucket,
        region,
        prefix,
        forcePathStyle,
        credentialRevision,
      }): RegisteredStorageConnection => ({
        id,
        name: label,
        endpoint,
        bucket,
        region,
        prefix,
        forcePathStyle,
        provider: "s3",
        credentialRevision,
        originalStorage: legacy.mode === "s3" && legacy.activeProfileId === id ? "active" : "retained",
      }),
    );
    const files = await this.files.list(["registered-connections"]);
    const added = await Promise.all(
      files.map(async (name) => {
        const record = (await this.files.read(["registered-connections", name])) as RecordFile | null;
        if (
          !record ||
          record.schema !== 1 ||
          !record.connection ||
          !record.secret ||
          name !== record.connection.id + ".json"
        )
          throw new ObjectStorageError("storageIntegrity");
        const connection = record.connection;
        if (!isObjectStorageConnection(connection)) return connection;
        return {
          ...connection,
          ...(providerSupportsCapability(this.providers, connection, "credential-rotation")
            ? { credentialRevision: (await this.currentKey(connection.id, record.secret)).revision }
            : {}),
          ...(legacy.mode === "s3" && legacy.activeProfileId === connection.id
            ? { originalStorage: "active" as const }
            : {}),
        };
      }),
    );
    return [...added.sort((left, right) => left.name.localeCompare(right.name)), ...originals];
  }

  async save(connection: RegisteredStorageConnection, secret: Record<string, unknown>) {
    const path = connectionPath(connection.id),
      proof = await this.files.scope(JSON.stringify([connection, secret])),
      current = (await this.files.read(path)) as RecordFile | null;
    if (current) {
      if (current.schema !== 1 || current.proof !== proof) throw new ObjectStorageError("storageConflict");
      return current.connection;
    }
    const record: RecordFile = {
      schema: 1,
      connection,
      proof,
      secret: await this.cipher.seal(this.binding(connection.id, connection.provider), secret),
    };
    if (await this.files.writeOnce(path, record)) return connection;
    const winner = (await this.files.read(path)) as RecordFile | null;
    if (winner?.schema === 1 && winner.proof === proof) return winner.connection;
    throw new ObjectStorageError("storageConflict");
  }

  async registerConnection(input: unknown, options?: { requireObjectWrite?: boolean }) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalidRegistration();
    const type = this.providerType((input as Record<string, unknown>).provider);
    if (
      type.registration.mode === "oauth-consent" ||
      !type.capabilities.includes("direct-registration") ||
      (options?.requireObjectWrite && !type.capabilities.includes("object-read-write"))
    )
      return invalidRegistration();
    const adapter = this.adapters.get(type.adapter);
    if (!adapter?.register) return invalidRegistration();
    return adapter.register({
      type,
      input,
      save: (connection, secret) =>
        connection.provider === type.id ? this.save(connection, secret) : invalidRegistration(),
    });
  }

  async beginOAuth(
    type: StorageProviderType,
    input: unknown,
    origin: string,
    session: string,
    consent?: StorageOAuthConsentPort,
  ): Promise<string> {
    const adapter = type.capabilities.includes("oauth-consent") ? this.adapters.get(type.adapter) : undefined;
    if (!adapter?.beginOAuth) return invalidRegistration();
    return adapter.beginOAuth({ type, input, origin, session, consent });
  }

  async addObjectStorage(input: unknown) {
    return this.registerConnection(input, { requireObjectWrite: true });
  }
}
