import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import {
  defaultStorageProviderDescriptor,
  isRegistrableStorageProvider,
  storageCapabilityAllowed,
  storageLocales,
  type BuiltinStorageProvider,
  type RegisteredStorageConnection,
  type StorageBrowserPresentation,
  type StorageCapability,
  type StorageLocale,
  type StorageProvider,
  type StorageProviderDescriptor,
  type StorageProviderIcon,
  type StorageProviderLabel,
} from "../../shared/storage/connection-catalog.js";

export const storageProviderLabel = {
  s3: "storageConnections.s3Compatible",
  oss: "storageConnections.aliyunOss",
  "google-drive": "storageConnections.googleDrive",
} as const satisfies Record<BuiltinStorageProvider, MessageId>;

export const storageProviderIcon = {
  s3: "database",
  oss: "cloud",
  "google-drive": "folderOpen",
} as const satisfies Record<BuiltinStorageProvider, StorageProviderIcon>;

export function resolveStorageProviderDescriptor(
  provider: StorageProvider,
  catalog?: readonly StorageProviderDescriptor[],
): StorageProviderDescriptor | undefined {
  if (catalog !== undefined) {
    return catalog.find((entry) => entry.id === provider);
  }
  return defaultStorageProviderDescriptor(provider);
}

export function resolveStorageProviderLabelValue(
  providerOrLabel: StorageProvider | StorageProviderLabel,
  catalog?: readonly StorageProviderDescriptor[],
): StorageProviderLabel | undefined {
  if (typeof providerOrLabel !== "string") return providerOrLabel;
  const descriptor = resolveStorageProviderDescriptor(providerOrLabel, catalog);
  if (descriptor) return descriptor.label;
  if (Object.hasOwn(storageProviderLabel, providerOrLabel)) {
    return storageProviderLabel[providerOrLabel as BuiltinStorageProvider];
  }
  return undefined;
}

export function formatStorageProviderLabel(
  providerOrLabel: StorageProvider | StorageProviderLabel,
  t: Translate,
  locale?: string,
  catalog?: readonly StorageProviderDescriptor[],
): string {
  if (typeof providerOrLabel !== "string") {
    const matched = storageLocales.find((candidate) => candidate === locale) as StorageLocale | undefined;
    return providerOrLabel[matched ?? "en"] || providerOrLabel.en;
  }
  const resolved = resolveStorageProviderLabelValue(providerOrLabel, catalog);
  if (!resolved) return providerOrLabel;
  if (typeof resolved === "string") return t(resolved);
  const matched = storageLocales.find((candidate) => candidate === locale) as StorageLocale | undefined;
  return resolved[matched ?? "en"] || resolved.en;
}

export function resolveStorageProviderIcon(
  provider: StorageProvider,
  catalog?: readonly StorageProviderDescriptor[],
  override?: StorageProviderIcon,
): StorageProviderIcon {
  if (override) return override;
  const descriptor = resolveStorageProviderDescriptor(provider, catalog);
  if (descriptor) return descriptor.icon;
  if (Object.hasOwn(storageProviderIcon, provider)) return storageProviderIcon[provider as BuiltinStorageProvider];
  return "database";
}

export { isRegistrableStorageProvider };

export function connectionSupportsCapability(
  connection: RegisteredStorageConnection,
  capability: StorageCapability,
  catalog?: readonly StorageProviderDescriptor[],
): boolean {
  const descriptor = resolveStorageProviderDescriptor(connection.provider, catalog);
  return storageCapabilityAllowed(connection, capability, descriptor);
}

export function resolveStorageBrowserPresentation(
  provider: StorageProvider,
  presentation?: StorageBrowserPresentation,
  catalog?: readonly StorageProviderDescriptor[],
): Required<Pick<StorageBrowserPresentation, "icon" | "rootLabel" | "opaqueFolderIds">> & StorageBrowserPresentation {
  const descriptor = resolveStorageProviderDescriptor(provider, catalog);
  const base = descriptor?.browser;
  return {
    label: presentation?.label ?? descriptor?.label,
    icon: presentation?.icon ?? resolveStorageProviderIcon(provider, catalog),
    rootLabel: presentation?.rootLabel ?? base?.rootLabel ?? "root",
    ...((presentation?.scopeNotice ?? base?.scopeNotice)
      ? { scopeNotice: presentation?.scopeNotice ?? base?.scopeNotice }
      : {}),
    opaqueFolderIds: presentation?.opaqueFolderIds ?? base?.opaqueFolderIds ?? false,
  };
}
