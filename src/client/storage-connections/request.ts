import { requestJson } from "../core/http-json.js";
import { isRecord } from "../../shared/records.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import {
  defaultStorageProviderDescriptor,
  isValidStorageProviderId,
  storageCapabilities,
  storageConnectionsPath,
  storageLocales,
  storageProviderIcons,
  storageProviders,
  type RegisteredStorageConnection,
  type StorageBrowserPresentation,
  type StorageCapability,
  type StorageDirectField,
  type StorageLocalizedText,
  type StorageProvider,
  type StorageProviderDescriptor,
  type StorageProviderIcon,
  type StorageProviderLabel,
  type StorageRegistrationPolicy,
} from "../../shared/storage/connection-catalog.js";

const messages = new Set<MessageId>([
  "storageConnections.administrator",
  "storageConnections.invalid",
  "storageConnections.conflict",
  "storageConnections.unavailable",
]);
const validCapabilities = new Set<string>(storageCapabilities);
const validIcons = new Set<string>(storageProviderIcons);

function parseProviderLabel(value: unknown): StorageProviderLabel | null {
  if (isMessageId(value)) return value;
  if (!isRecord(value) || Object.keys(value).length !== storageLocales.length) return null;
  const localized: Record<string, string> = {};
  for (const locale of storageLocales) {
    const entry = Object.hasOwn(value, locale) ? value[locale] : undefined;
    if (typeof entry !== "string" || !entry.trim() || entry.length > 240) return null;
    localized[locale] = entry;
  }
  return localized as StorageLocalizedText;
}

function parseDirectField(value: unknown): StorageDirectField | null {
  if (!isRecord(value) || typeof value.id !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(value.id)) return null;
  if (["constructor", "prototype", "__proto__"].includes(value.id)) return null;
  const label = parseProviderLabel(value.label);
  if (!label) return null;
  if (value.kind !== "text" && value.kind !== "url" && value.kind !== "password") return null;
  if (typeof value.required !== "boolean") return null;
  if (typeof value.maxLength !== "number" || !Number.isSafeInteger(value.maxLength) || value.maxLength < 1) return null;
  if (value.secret !== undefined && typeof value.secret !== "boolean") return null;
  return {
    id: value.id,
    label,
    kind: value.kind,
    required: value.required,
    maxLength: value.maxLength,
    ...(value.secret !== undefined ? { secret: value.secret } : {}),
  };
}

function parseRegistrationPolicy(value: unknown): StorageRegistrationPolicy | null {
  if (!isRecord(value) || typeof value.mode !== "string") return null;
  if (value.mode === "object-s3") {
    if (typeof value.defaultEndpoint !== "string" || typeof value.allowPathStyle !== "boolean") return null;
    if (value.regionPlaceholder !== undefined && typeof value.regionPlaceholder !== "string") return null;
    if (value.endpointPlaceholder !== undefined && typeof value.endpointPlaceholder !== "string") return null;
    return {
      mode: "object-s3",
      defaultEndpoint: value.defaultEndpoint,
      allowPathStyle: value.allowPathStyle,
      ...(value.regionPlaceholder ? { regionPlaceholder: value.regionPlaceholder } : {}),
      ...(value.endpointPlaceholder ? { endpointPlaceholder: value.endpointPlaceholder } : {}),
    };
  }
  if (value.mode === "oauth-consent") {
    if (
      typeof value.callbackPath !== "string" ||
      typeof value.completePath !== "string" ||
      typeof value.consentOrigin !== "string" ||
      typeof value.consentPath !== "string"
    )
      return null;
    if (value.helpMessageId !== undefined && !isMessageId(value.helpMessageId)) return null;
    return {
      mode: "oauth-consent",
      callbackPath: value.callbackPath,
      completePath: value.completePath,
      consentOrigin: value.consentOrigin,
      consentPath: value.consentPath,
      ...(value.helpMessageId ? { helpMessageId: value.helpMessageId } : {}),
    };
  }
  if (value.mode === "custom-direct") {
    if (!Array.isArray(value.fields) || value.fields.length > 32) return null;
    const fields: StorageDirectField[] = [];
    for (const rawField of value.fields) {
      const parsed = parseDirectField(rawField);
      if (!parsed) return null;
      fields.push(parsed);
    }
    if (new Set(fields.map((f) => f.id)).size !== fields.length) return null;
    return { mode: "custom-direct", fields };
  }
  return null;
}

function parseBrowserPresentation(
  value: unknown,
): Omit<StorageBrowserPresentation, "label" | "icon"> | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  if (value.rootLabel !== undefined && value.rootLabel !== "root" && value.rootLabel !== "myDrive") return null;
  if (value.scopeNotice !== undefined && value.scopeNotice !== "driveScope") return null;
  if (value.opaqueFolderIds !== undefined && typeof value.opaqueFolderIds !== "boolean") return null;
  return {
    ...(value.rootLabel ? { rootLabel: value.rootLabel } : {}),
    ...(value.scopeNotice ? { scopeNotice: value.scopeNotice } : {}),
    ...(value.opaqueFolderIds !== undefined ? { opaqueFolderIds: value.opaqueFolderIds } : {}),
  };
}

function parseProviderDescriptor(value: unknown): StorageProviderDescriptor | null {
  if (!isRecord(value) || !isValidStorageProviderId(value.id) || !isValidStorageProviderId(value.adapter)) return null;
  const label = parseProviderLabel(value.label);
  if (!label || typeof value.icon !== "string" || !validIcons.has(value.icon)) return null;
  if (!Array.isArray(value.capabilities) || !value.capabilities.length) return null;
  const capabilities: StorageCapability[] = [];
  for (const item of value.capabilities) {
    if (typeof item !== "string" || !validCapabilities.has(item)) return null;
    capabilities.push(item as StorageCapability);
  }
  if (new Set(capabilities).size !== capabilities.length) return null;
  const registration = parseRegistrationPolicy(value.registration);
  if (!registration) return null;
  const browser = parseBrowserPresentation(value.browser);
  if (browser === null) return null;
  return {
    id: value.id,
    adapter: value.adapter,
    label,
    icon: value.icon as StorageProviderIcon,
    capabilities,
    registration,
    ...(browser ? { browser } : {}),
    ...(registration.mode === "object-s3"
      ? { defaultEndpoint: registration.defaultEndpoint, allowPathStyle: registration.allowPathStyle }
      : {}),
  };
}

export function storageRequest<T>(
  body?: unknown,
  signal?: AbortSignal,
  validate?: (value: unknown) => boolean,
): Promise<T> {
  return requestJson(storageConnectionsPath, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
    body,
    validate,
    error(_status, payload) {
      const detail = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      const id = detail.messageId;
      return new StorageConnectionError(isMessageId(id) && messages.has(id) ? id : "storageConnections.unavailable");
    },
  });
}
export class StorageConnectionError extends Error {
  constructor(readonly messageId: MessageId) {
    super(messageId);
  }
}

export async function listStorageConnections(signal: AbortSignal): Promise<{
  connections: RegisteredStorageConnection[];
  providers: StorageProvider[];
  providerCatalog: StorageProviderDescriptor[];
}> {
  const value = await storageRequest<{
    connections: RegisteredStorageConnection[];
    providers?: unknown;
    providerCatalog?: unknown;
  }>(undefined, signal, (result) => isRecord(result) && Array.isArray(result.connections));

  if (value.providerCatalog !== undefined) {
    if (!Array.isArray(value.providerCatalog)) throw new StorageConnectionError("storageConnections.unavailable");
    const catalog: StorageProviderDescriptor[] = [];
    for (const item of value.providerCatalog) {
      const parsed = parseProviderDescriptor(item);
      if (!parsed) throw new StorageConnectionError("storageConnections.unavailable");
      catalog.push(parsed);
    }
    const providers = catalog.map((item) => item.id);
    if (new Set(providers).size !== providers.length) {
      throw new StorageConnectionError("storageConnections.unavailable");
    }
    if (
      value.providers !== undefined &&
      (!Array.isArray(value.providers) ||
        value.providers.length !== providers.length ||
        value.providers.some((id, index) => id !== providers[index]))
    ) {
      throw new StorageConnectionError("storageConnections.unavailable");
    }
    return { connections: value.connections, providers, providerCatalog: catalog };
  }

  // Older server versions omit providerCatalog. A present (even empty) legacy providers list is authoritative.
  const legacyIds = value.providers === undefined ? [...storageProviders] : value.providers;
  if (
    !Array.isArray(legacyIds) ||
    !legacyIds.every((id) => typeof id === "string" && Boolean(defaultStorageProviderDescriptor(id))) ||
    new Set(legacyIds).size !== legacyIds.length
  )
    throw new StorageConnectionError("storageConnections.unavailable");
  const providerCatalog = (legacyIds as string[]).map((id) => defaultStorageProviderDescriptor(id)!);
  return {
    connections: value.connections,
    providers: providerCatalog.map((item) => item.id),
    providerCatalog,
  };
}
