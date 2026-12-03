import { storageConnectionsPath } from "../storage/connection-catalog.js";

export {
  registeredStorageId,
  storageConnectionsPath,
  storageProviders,
  storageToolsPath,
  type RegisteredStorageConnection,
  type StorageProvider,
} from "../storage/connection-catalog.js";

export const googleStorageCallbackPath = storageConnectionsPath + "/google/callback";
export const googleStorageCompletePath = storageConnectionsPath + "/google/complete";
