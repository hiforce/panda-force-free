import type {
  OriginalStorageConnection,
  OriginalStorageKind,
  OriginalStorageOperation,
  OriginalStorageSettings,
} from "../../shared/storage/contracts.js";
import { registeredStorageId } from "../../shared/workspace-tools/storage.js";
import { stableJson } from "../../shared/stable-json.js";
import { ObjectStorageError } from "./contracts.js";
import type { PrivateStorageFiles } from "./private-files.js";
import { PrivateS3Client } from "./s3.js";
import { profileIdentity, StorageProfileFiles } from "./profile-files.js";
import {
  storageMutation,
  storageConfigurationRecord,
  storageRecord,
  storageOperationId,
  storageTargetId,
  storageInteger,
  storageDigest,
  type StorageConfigurationRecord,
  type StorageProfileReference,
} from "./config-codec.js";

export interface RegisteredObjectTarget {
  profile: OriginalStorageConnection & { id: string; prefix: string };
  digest: string;
  credentialRevision: number;
  client: PrivateS3Client;
}

const generation = (revision: number) => String(storageInteger(revision, 1)).padStart(10, "0") + ".json";
const integrity = (): never => {
  throw new ObjectStorageError("storageIntegrity");
};
const conflict = (): never => {
  throw new ObjectStorageError("storageConflict");
};
const initial = (): StorageConfigurationRecord => ({
  schema: 1,
  revision: 0,
  operationId: null,
  signature: null,
  mode: "local",
  kinds: ["image", "video"],
  activeProfileId: null,
  profiles: [],
});
const operationPath = (id: string, saved = false) => [
  "configuration-operations",
  id.slice(0, 2),
  id + (saved ? ".saved.json" : ".json"),
];

/** Configuration activates an immutable provider and separate credential generation in one CAS publication. */
export class OriginalStorageConfiguration {
  private readonly profileFiles: StorageProfileFiles;

  constructor(
    readonly files: PrivateStorageFiles,
    private readonly registeredTarget?: (id: string) => Promise<RegisteredObjectTarget | null>,
  ) {
    this.profileFiles = new StorageProfileFiles(files);
  }
  private async current(): Promise<StorageConfigurationRecord> {
    const names = (await this.files.list(["config"])).filter((name) => /^\d{10}\.json$/.test(name));
    if (!names.length) return initial();
    const name = names.at(-1)!,
      value = storageConfigurationRecord(await this.files.read(["config", name]));
    if (generation(value.revision) !== name) return integrity();
    return value;
  }
  private async view(record: StorageConfigurationRecord): Promise<OriginalStorageSettings> {
    const profiles: OriginalStorageSettings["profiles"] = [];
    for (const reference of record.profiles) {
      const profile = await this.profileFiles.readProfile(reference);
      profiles.push({
        ...profileIdentity(profile),
        id: profile.id,
        credentialRevision: reference.credentialRevision,
        accessKeyHint: reference.accessKeyHint,
      });
    }
    return {
      schema: 1,
      revision: record.revision,
      mode: record.mode,
      kinds: record.kinds,
      activeProfileId: record.activeProfileId,
      operationId: record.operationId,
      profiles,
    };
  }
  async read() {
    return this.view(await this.current());
  }
  private async result(savedRevision: number) {
    const settings = await this.read();
    if (settings.revision < savedRevision) return integrity();
    return { savedRevision, settings };
  }
  private operationRecord(value: unknown) {
    const record = storageRecord(value, ["schema", "operationId", "revision", "signature"]);
    if (record.schema !== 1) return integrity();
    return {
      schema: 1 as const,
      operationId: storageOperationId(record.operationId),
      revision: storageInteger(record.revision),
      signature: storageDigest(record.signature),
    };
  }
  private async completed(input: { operationId: string; revision: number }, signature: string) {
    const value = { schema: 1, operationId: input.operationId, revision: input.revision + 1, signature };
    if (
      !(await this.files.writeOnce(operationPath(input.operationId, true), value)) &&
      stableJson(await this.files.read(operationPath(input.operationId, true))) !== stableJson(value)
    )
      return integrity();
  }
  async operation(value: string): Promise<OriginalStorageOperation | null> {
    const id = storageOperationId(value),
      raw = await this.files.read(operationPath(id));
    if (raw === null) return null;
    const intent = this.operationRecord(raw),
      current = await this.current();
    if (intent.operationId !== id) return integrity();
    let saved = await this.files.read(operationPath(id, true));
    if (saved === null) {
      const candidate = await this.files.read(["config", generation(intent.revision + 1)]);
      if (candidate !== null) {
        const record = storageConfigurationRecord(candidate);
        if (record.operationId === id && record.signature === intent.signature) {
          await this.completed(intent, intent.signature);
          saved = await this.files.read(operationPath(id, true));
        }
      }
    }
    if (saved !== null) {
      const receipt = this.operationRecord(saved);
      if (
        receipt.operationId !== id ||
        receipt.signature !== intent.signature ||
        receipt.revision !== intent.revision + 1
      )
        return integrity();
      const observed = await this.current();
      if (observed.revision < receipt.revision) return integrity();
      return { id, state: "saved", savedRevision: receipt.revision, currentRevision: observed.revision };
    }
    return {
      id,
      state: current.revision > intent.revision ? "not-saved" : "pending",
      savedRevision: null,
      currentRevision: current.revision,
    };
  }
  async save(value: unknown) {
    const input = storageMutation(value),
      signature = await this.files.scope(stableJson(input)),
      intent = { schema: 1, operationId: input.operationId, revision: input.revision, signature },
      intentPath = operationPath(input.operationId);
    if (
      !(await this.files.writeOnce(intentPath, intent)) &&
      stableJson(await this.files.read(intentPath)) !== stableJson(intent)
    )
      return conflict();
    const receipt = await this.files.read(operationPath(input.operationId, true));
    if (receipt !== null) {
      const previous = this.operationRecord(receipt);
      if (
        previous.operationId !== input.operationId ||
        previous.signature !== signature ||
        previous.revision !== input.revision + 1
      )
        return integrity();
      return this.result(previous.revision);
    }
    const previousResult = await this.files.read(["config", generation(input.revision + 1)]);
    if (previousResult !== null) {
      const saved = storageConfigurationRecord(previousResult);
      if (saved.operationId !== input.operationId || saved.signature !== signature) return conflict();
      await this.completed(input, signature);
      return this.result(saved.revision);
    }
    const current = await this.current();
    if (current.revision !== input.revision) return conflict();
    const next: StorageConfigurationRecord = {
      ...current,
      profiles: [...current.profiles],
      revision: current.revision + 1,
      operationId: input.operationId,
      signature,
    };
    let reference: StorageProfileReference | undefined;
    if (input.action === "credentials") {
      const old = current.profiles.find((profile) => profile.id === input.profileId);
      if (!old || old.credentialRevision !== input.credentialRevision) return conflict();
      reference = await this.profileFiles.stageCredentials(
        old,
        old.credentialRevision + 1,
        input,
        input.credentials,
        signature,
      );
    } else {
      next.mode = input.mode;
      next.kinds = input.kinds;
      if (input.action === "placement" && input.mode === "s3") {
        const id = input.profileId;
        if (registeredStorageId.test(id)) {
          if (!(await this.registeredTarget?.(id))) throw new ObjectStorageError("storageInvalidConfiguration");
        } else if (!current.profiles.some((profile) => profile.id === id)) return conflict();
        next.activeProfileId = id;
      } else if (input.action === "configure" && input.profile) {
        reference = await this.profileFiles.stageProfile(input, current, signature);
        next.activeProfileId = reference.id;
      }
      if (next.mode === "s3" && !next.activeProfileId) throw new ObjectStorageError("storageInvalidConfiguration");
    }
    if (reference) {
      const at = next.profiles.findIndex((profile) => profile.id === reference.id);
      if (at < 0) next.profiles.push(reference);
      else next.profiles[at] = reference;
    }
    if (next.profiles.length > 128) throw new ObjectStorageError("storageTooLarge");
    const validated = storageConfigurationRecord(next);
    if (!(await this.files.writeOnce(["config", generation(next.revision)], validated))) {
      const saved = storageConfigurationRecord(await this.files.read(["config", generation(next.revision)]));
      if (saved.operationId !== input.operationId || saved.signature !== signature) return conflict();
    }
    await this.completed(input, signature);
    return this.result(next.revision);
  }
  async client(profileId: string, expectedDigest?: string) {
    return this.resolveTarget(await this.current(), profileId, expectedDigest);
  }
  private async resolveTarget(current: StorageConfigurationRecord, profileId: string, expectedDigest?: string) {
    storageTargetId(profileId);
    if (registeredStorageId.test(profileId)) {
      const target = await this.registeredTarget?.(profileId);
      if (!target || (expectedDigest !== undefined && target.digest !== expectedDigest)) return integrity();
      return target;
    }
    const reference = current.profiles.find((profile) => profile.id === profileId);
    if (!reference || (expectedDigest !== undefined && reference.digest !== expectedDigest)) return integrity();
    const profile = await this.profileFiles.readProfile(reference),
      credentials = await this.profileFiles.readCredentials(reference);
    return {
      profile,
      digest: reference.digest,
      credentialRevision: reference.credentialRevision,
      client: new PrivateS3Client(profile, credentials),
    };
  }
  async memoryPackagesEnabled() {
    const current = await this.current();
    return current.mode === "s3" && current.kinds.includes("project-memory-package");
  }
  async memoryPackageTarget() {
    const target = await this.writeTarget("project-memory-package");
    if (!target) return null;
    return { ...target, installation: await this.files.installation() };
  }
  async writeTarget(kind: OriginalStorageKind) {
    const current = await this.current();
    if (current.mode !== "s3" || !current.kinds.includes(kind)) return null;
    if (!current.activeProfileId) return integrity();
    return this.resolveTarget(current, current.activeProfileId);
  }
}
