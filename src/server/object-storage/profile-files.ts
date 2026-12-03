import type { OriginalStorageCredentials, OriginalStorageMutation } from "../../shared/storage/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import {
  storageCredentials,
  storageDigest,
  storageInteger,
  storageOperationId,
  storageProfileId,
  storageRecord,
  storedStorageProfile,
  type StoredStorageProfile,
  type StorageConfigurationRecord,
  type StorageProfileReference,
} from "./config-codec.js";
import { ObjectStorageError } from "./contracts.js";
import type { PrivateStorageFiles } from "./private-files.js";
import { storageSha256 } from "./sigv4.js";

export const profileIdentity = (
  profile: Omit<StoredStorageProfile, "schema" | "id" | "createdAt" | "operationId" | "signature">,
) => ({
  endpoint: profile.endpoint,
  region: profile.region,
  bucket: profile.bucket,
  prefix: profile.prefix,
  forcePathStyle: profile.forcePathStyle,
  label: profile.label,
});

/** Reads and stages immutable provider profiles and their separately signed credential generations. */
export class StorageProfileFiles {
  constructor(private readonly files: PrivateStorageFiles) {}

  async readProfile(reference: StorageProfileReference) {
    const profile = storedStorageProfile(await this.files.read(["profiles", reference.id + ".json"]));
    if (profile.id !== reference.id || storageSha256(stableJson(profile)) !== reference.digest)
      throw new ObjectStorageError("storageIntegrity");
    return profile;
  }
  async readCredentials(reference: StorageProfileReference) {
    const value = storageRecord(
      await this.files.read(["credentials", reference.id, reference.credentialId + ".json"]),
      ["schema", "profileId", "id", "revision", "requestSignature", "credentials", "signature"],
    );
    if (
      value.schema !== 1 ||
      storageProfileId(value.profileId) !== reference.id ||
      storageOperationId(value.id) !== reference.credentialId ||
      storageInteger(value.revision, 1) !== reference.credentialRevision
    )
      throw new ObjectStorageError("storageIntegrity");
    const credentials = storageCredentials(value.credentials),
      content = {
        schema: 1,
        profileId: reference.id,
        id: reference.credentialId,
        revision: reference.credentialRevision,
        requestSignature: storageDigest(value.requestSignature),
        credentials,
      };
    if (
      (await this.files.scope(stableJson(content))) !== value.signature ||
      credentials.accessKeyId.slice(-4) !== reference.accessKeyHint
    )
      throw new ObjectStorageError("storageIntegrity");
    return credentials;
  }
  async stageCredentials(
    profile: { id: string; digest: string },
    revision: number,
    input: OriginalStorageMutation,
    credentials: OriginalStorageCredentials,
    signature: string,
  ): Promise<StorageProfileReference> {
    const content = {
        schema: 1,
        profileId: profile.id,
        id: input.operationId,
        revision,
        requestSignature: signature,
        credentials,
      },
      record = { ...content, signature: await this.files.scope(stableJson(content)) },
      path = ["credentials", profile.id, input.operationId + ".json"];
    if (!(await this.files.writeOnce(path, record))) {
      const previous = await this.files.read(path);
      if (stableJson(previous) !== stableJson(record)) throw new ObjectStorageError("storageConflict");
    }
    return {
      ...profile,
      credentialId: input.operationId,
      credentialRevision: revision,
      accessKeyHint: credentials.accessKeyId.slice(-4),
    };
  }
  async stageProfile(
    input: Extract<OriginalStorageMutation, { action: "configure" }>,
    current: StorageConfigurationRecord,
    signature: string,
  ) {
    const requested = input.profile!;
    const old = requested.id ? current.profiles.find((value) => value.id === requested.id) : undefined;
    if (requested.id && !old) throw new ObjectStorageError("storageConflict");
    const previous = old ? await this.readProfile(old) : undefined,
      unchanged = previous && stableJson(profileIdentity(previous)) === stableJson(profileIdentity(requested));
    if (old && unchanged) {
      return requested.credentials
        ? this.stageCredentials(old, old.credentialRevision + 1, input, requested.credentials, signature)
        : old;
    }
    // A new endpoint never receives a kept secret from the old connection without an explicit new credential input.
    if (!requested.credentials && (!old || !previous || requested.endpoint !== previous.endpoint))
      throw new ObjectStorageError("storageInvalidConfiguration");
    const credentials = requested.credentials ?? (await this.readCredentials(old!)),
      id = "s-" + (await this.files.scope("profile:" + input.operationId)).slice(0, 40),
      path = ["profiles", id + ".json"];
    let profile: StoredStorageProfile = {
      schema: 1,
      id,
      ...profileIdentity(requested),
      createdAt: Date.now(),
      operationId: input.operationId,
      signature,
    };
    if (!(await this.files.writeOnce(path, profile))) {
      const existing = storedStorageProfile(await this.files.read(path));
      if (
        existing.id !== id ||
        existing.operationId !== input.operationId ||
        existing.signature !== signature ||
        stableJson(profileIdentity(existing)) !== stableJson(profileIdentity(requested))
      )
        throw new ObjectStorageError("storageConflict");
      profile = existing;
    }
    return this.stageCredentials({ id, digest: storageSha256(stableJson(profile)) }, 1, input, credentials, signature);
  }
}
