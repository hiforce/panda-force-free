import { isMessageId } from "../../shared/i18n/message-id.js";
import { isRecord } from "../../shared/records.js";
import {
  googleStorageCallbackPath,
  googleStorageCompletePath,
  isValidStorageProviderId,
  oauthDriveCapabilities,
  objectS3Capabilities,
  storageCapabilities,
  storageLocales,
  storageProviderIcons,
  type StorageCapability,
  type StorageLocalizedText,
  type StorageProviderIcon,
  type StorageProviderLabel,
  type StorageProviderType,
} from "../../shared/storage/connection-catalog.js";
import { SystemPluginCatalog, systemPluginCatalog, type SystemPluginDefinition } from "./system-catalog.js";

const validIcons = new Set<string>(storageProviderIcons);
const validCapabilities = new Set<string>(storageCapabilities);

function exactKeys(
  data: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  plugin: SystemPluginDefinition,
) {
  if (Object.keys(data).some((key) => !allowed.includes(key))) invalid(plugin);
}

function resolveStorageCapabilities(
  declared: unknown,
  supported: readonly StorageCapability[],
  plugin: SystemPluginDefinition,
): readonly StorageCapability[] {
  if (declared === undefined) return supported;
  if (!Array.isArray(declared) || !declared.length || declared.length > supported.length) invalid(plugin);
  const allowed = new Set<string>(supported);
  const selected: StorageCapability[] = [];
  for (const item of declared) {
    if (typeof item !== "string" || !validCapabilities.has(item) || !allowed.has(item)) invalid(plugin);
    selected.push(item as StorageCapability);
  }
  if (new Set(selected).size !== selected.length) invalid(plugin);
  return selected;
}

function invalid(plugin: SystemPluginDefinition): never {
  throw new Error("Invalid storage plugin: " + plugin.typeId);
}

function parseText(value: unknown, plugin: SystemPluginDefinition, maxLength = 240): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
    invalid(plugin);
  return value.trim();
}

function parseLabel(value: unknown, plugin: SystemPluginDefinition): StorageProviderLabel {
  if (typeof value === "string") {
    if (!isMessageId(value)) invalid(plugin);
    return value;
  }
  if (!isRecord(value) || Object.keys(value).length !== storageLocales.length) invalid(plugin);
  const localized: Record<string, string> = {};
  for (const locale of storageLocales) {
    if (!Object.hasOwn(value, locale)) invalid(plugin);
    localized[locale] = parseText(value[locale], plugin, 240);
  }
  return localized as StorageLocalizedText;
}

function parseIcon(value: unknown, plugin: SystemPluginDefinition): StorageProviderIcon {
  if (typeof value !== "string" || !validIcons.has(value)) invalid(plugin);
  return value as StorageProviderIcon;
}

function validateDefaultEndpoint(template: unknown, plugin: SystemPluginDefinition): string {
  if (typeof template !== "string" || !template || template.length > 512 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(template))
    invalid(plugin);
  const probe = template.replaceAll("{region}", "us-east-1");
  if (probe.includes("{") || probe.includes("}") || probe.includes("\\")) invalid(plugin);
  let url: URL;
  try {
    url = new URL(probe);
  } catch {
    invalid(plugin);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/")
    invalid(plugin);
  return template.replace(/\/$/, "");
}

function parseObject(plugin: SystemPluginDefinition): StorageProviderType {
  exactKeys(
    plugin.data,
    [
      "label",
      "icon",
      "scope",
      "defaultEndpoint",
      "allowPathStyle",
      "regionPlaceholder",
      "endpointPlaceholder",
      "capabilities",
    ],
    plugin,
  );
  if (!isValidStorageProviderId(plugin.typeId) || typeof plugin.data.allowPathStyle !== "boolean") invalid(plugin);
  const defaultEndpoint = validateDefaultEndpoint(plugin.data.defaultEndpoint, plugin);
  const label = parseLabel(plugin.data.label, plugin);
  const icon = parseIcon(plugin.data.icon, plugin);
  const capabilities = resolveStorageCapabilities(plugin.data.capabilities, objectS3Capabilities, plugin);
  const regionPlaceholder =
    plugin.data.regionPlaceholder === undefined ? undefined : parseText(plugin.data.regionPlaceholder, plugin, 64);
  const endpointPlaceholder =
    plugin.data.endpointPlaceholder === undefined ? undefined : parseText(plugin.data.endpointPlaceholder, plugin, 512);
  return {
    id: plugin.typeId,
    adapter: "object-s3",
    label,
    icon,
    capabilities,
    defaultEndpoint,
    allowPathStyle: plugin.data.allowPathStyle,
    registration: {
      mode: "object-s3",
      defaultEndpoint,
      allowPathStyle: plugin.data.allowPathStyle,
      ...(regionPlaceholder ? { regionPlaceholder } : {}),
      ...(endpointPlaceholder ? { endpointPlaceholder } : {}),
    },
    browser: { rootLabel: "root", opaqueFolderIds: false },
  };
}

function parseDrive(plugin: SystemPluginDefinition): StorageProviderType {
  exactKeys(plugin.data, ["label", "icon", "scope", "capabilities"], plugin);
  if (!isValidStorageProviderId(plugin.typeId)) invalid(plugin);
  const label = parseLabel(plugin.data.label, plugin);
  const icon = parseIcon(plugin.data.icon, plugin);
  const capabilities = resolveStorageCapabilities(plugin.data.capabilities, oauthDriveCapabilities, plugin);
  return {
    id: plugin.typeId,
    adapter: "google-drive",
    label,
    icon,
    capabilities,
    registration: {
      mode: "oauth-consent",
      callbackPath: googleStorageCallbackPath,
      completePath: googleStorageCompletePath,
      consentOrigin: "https://accounts.google.com",
      consentPath: "/o/oauth2/v2/auth",
      helpMessageId: "storageConnections.googleHelp",
    },
    browser: { rootLabel: "myDrive", scopeNotice: "driveScope", opaqueFolderIds: true },
  };
}

export function installedStorageTypes(
  catalog: SystemPluginCatalog = systemPluginCatalog(),
  extraAdapters?: ReadonlyMap<string, (plugin: SystemPluginDefinition) => StorageProviderType>,
): StorageProviderType[] {
  const adapters = new Map<string, (plugin: SystemPluginDefinition) => StorageProviderType>([
    ["object-s3", parseObject],
    ["google-drive", parseDrive],
  ]);
  if (extraAdapters) {
    for (const [id, parser] of extraAdapters) adapters.set(id, parser);
  }
  return catalog.bind("storage", adapters, (plugin) => plugin.data.scope === "registered");
}
