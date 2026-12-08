import type { StorageProvider } from "../../shared/storage/connection-catalog.js";
import { systemPluginCatalog, type SystemPluginDefinition } from "./system-catalog.js";
import { ObjectStorageError } from "../object-storage/contracts.js";

type ObjectProviderType = { id: "s3" | "oss"; adapter: "object-s3"; defaultEndpoint: string; allowPathStyle: boolean };
type DriveProviderType = { id: "google-drive"; adapter: "google-drive" };
type StorageProviderType = ObjectProviderType | DriveProviderType;

function parseObject(plugin: SystemPluginDefinition): StorageProviderType {
  if (
    (plugin.typeId !== "s3" && plugin.typeId !== "oss") ||
    typeof plugin.data.defaultEndpoint !== "string" ||
    !/^https:\/\/[a-z0-9.-]*\{region\}[a-z0-9.-]*$/.test(plugin.data.defaultEndpoint) ||
    typeof plugin.data.allowPathStyle !== "boolean"
  )
    throw new Error("Invalid object storage plugin: " + plugin.typeId);
  return {
    id: plugin.typeId,
    adapter: "object-s3",
    defaultEndpoint: plugin.data.defaultEndpoint,
    allowPathStyle: plugin.data.allowPathStyle,
  };
}
function parseDrive(plugin: SystemPluginDefinition): StorageProviderType {
  if (plugin.typeId !== "google-drive") throw new Error("Invalid drive storage plugin: " + plugin.typeId);
  return { id: plugin.typeId, adapter: "google-drive" };
}
export function installedStorageTypes(): StorageProviderType[] {
  return systemPluginCatalog().bind(
    "storage",
    new Map<string, (plugin: SystemPluginDefinition) => StorageProviderType>([
      ["object-s3", parseObject],
      ["google-drive", parseDrive],
    ]),
    (plugin) => plugin.data.scope === "registered",
  );
}
export function installedStorageProviderIds(): StorageProvider[] {
  return installedStorageTypes().map((item) => item.id);
}
export function installedStorageType(provider: unknown) {
  const type = installedStorageTypes().find((item) => item.id === provider);
  if (!type) throw new ObjectStorageError("storageInvalidConfiguration");
  return type;
}
