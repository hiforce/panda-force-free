export const storageToolsPath = "/tools/storage";
export const storageConnectionsPath = "/api/system/storage-connections";

export const registeredStorageId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export const storageProviders = ["s3", "oss", "google-drive"] as const;
export type StorageProvider = (typeof storageProviders)[number];

/** Server composition binds validated provider descriptors; storage does not discover plugins. */
export type StorageProviderType =
  | { id: "s3" | "oss"; adapter: "object-s3"; defaultEndpoint: string; allowPathStyle: boolean }
  | { id: "google-drive"; adapter: "google-drive" };

export type RegisteredStorageConnection = {
  id: string;
  name: string;
} & (
  | {
      provider: "s3" | "oss";
      endpoint: string;
      bucket: string;
      region: string;
      prefix: string;
      forcePathStyle: boolean;
      credentialRevision?: number;
      originalStorage?: "active" | "retained";
    }
  | { provider: "google-drive"; account: string }
);
