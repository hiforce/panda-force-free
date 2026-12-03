import type { MessageId } from "../../shared/i18n/messages.js";
import type { StorageProvider } from "../../shared/storage/connection-catalog.js";

export const storageProviderLabel = {
  s3: "storageConnections.s3Compatible",
  oss: "storageConnections.aliyunOss",
  "google-drive": "storageConnections.googleDrive",
} as const satisfies Record<StorageProvider, MessageId>;
export const storageProviderIcon = { s3: "database", oss: "cloud", "google-drive": "folderOpen" } as const;
