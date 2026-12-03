import type { OriginalStorageConfiguration } from "../../object-storage/configuration.js";
import { ObjectStorageError } from "../../object-storage/contracts.js";
import type { MemoryPackageStorage } from "../package-transport-port.js";

type StorageConfiguration = Pick<
  OriginalStorageConfiguration,
  "memoryPackageTarget" | "memoryPackagesEnabled" | "client"
>;

export function memoryPackageObjectStorage(
  configuration: StorageConfiguration,
  enabled: () => boolean = () => true,
): MemoryPackageStorage {
  return {
    available: () => (enabled() ? configuration.memoryPackagesEnabled() : Promise.resolve(false)),
    async target() {
      const target = enabled() ? await configuration.memoryPackageTarget() : null;
      if (!target) return null;
      const { digest, installation, profile } = target;
      return { digest, installation, profileId: profile.id, prefix: profile.prefix };
    },
    async multipart(profile, digest) {
      return (await configuration.client(profile, digest)).client.multipart();
    },
    failure(error) {
      if (!(error instanceof ObjectStorageError)) return undefined;
      return { automatic: error.retryable, manual: error.retryable || error.code === "storageDenied" };
    },
  };
}
