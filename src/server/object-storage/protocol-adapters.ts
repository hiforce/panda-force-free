import {
  defaultStorageProviderDescriptor,
  isObjectStorageConnection,
  oauthDriveCapabilities,
  storageCapabilityAllowed,
  objectS3Capabilities,
  type RegisteredStorageConnection,
  type StorageBrowserPresentation,
  type StorageCapability,
  type StorageProvider,
  type StorageProviderType,
} from "../../shared/storage/connection-catalog.js";
import type { StorageBrowserPage } from "../../shared/workspace-tools/storage-browser.js";
import { driveBrowser, type DriveTokenManager } from "./browser-drive.js";
import { StorageBrowseError } from "./browser-errors.js";
import type { RegisteredObjectTarget } from "./configuration.js";
import { objectBrowserKey } from "./s3-list.js";
import { validateS3Connection, validateS3Credentials } from "./s3.js";
import { ObjectStorageError } from "./contracts.js";
import { registeredStorageId } from "../../shared/storage/connection-catalog.js";

function invalidConfiguration(): never {
  throw new ObjectStorageError("storageInvalidConfiguration");
}

function invalidBrowsePath(): never {
  throw new StorageBrowseError("invalidPath", 400);
}

export function parseRegistrationFields(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalidConfiguration();
  const value = input as Record<string, unknown>;
  const field = (name: string, limit: number, optional = false) => {
    const text = value[name] ?? "";
    if (
      typeof text !== "string" ||
      text.length > limit ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(text) ||
      (!text.trim() && !optional)
    )
      return invalidConfiguration();
    return text.trim();
  };
  const id = field("id", 36),
    name = field("name", 120);
  if (!registeredStorageId.test(id)) return invalidConfiguration();
  return { id, name, value, field };
}

export interface StorageBrowserRuntime {
  readonly driveTokens: DriveTokenManager;
  readonly send: typeof fetch;
}

export interface StorageBrowserSession {
  readonly name: string;
  readonly provider: StorageProvider;
  readonly presentation?: StorageBrowserPresentation;
  list(
    folder: string,
    cursor: string,
    signal: AbortSignal,
  ): Promise<Omit<StorageBrowserPage, "provider" | "name" | "presentation">>;
  download?(file: string, signal: AbortSignal): Promise<{ name: string; response: Response; signal: AbortSignal }>;
}

export interface StorageOAuthConsentPort {
  begin(input: unknown, origin: string, browserToken: string, provider?: string): Promise<string>;
}

export interface StorageProtocolAdapter {
  readonly id: string;
  readonly capabilities: readonly StorageCapability[];
  register?(context: {
    readonly type: StorageProviderType;
    readonly input: unknown;
    save(
      connection: RegisteredStorageConnection,
      secret: Record<string, unknown>,
    ): Promise<RegisteredStorageConnection>;
  }): Promise<RegisteredStorageConnection>;
  beginOAuth?(context: {
    readonly type: StorageProviderType;
    readonly input: unknown;
    readonly origin: string;
    readonly session: string;
    readonly consent?: StorageOAuthConsentPort;
  }): Promise<string>;
  openBrowser?(context: {
    readonly type?: StorageProviderType;
    readonly connection: RegisteredStorageConnection;
    readSecret(): Promise<Record<string, unknown>>;
    objectTarget(): Promise<RegisteredObjectTarget | null>;
    browseObjectTarget?(): Promise<RegisteredObjectTarget | null>;
    readonly signal: AbortSignal;
    readonly runtime: StorageBrowserRuntime;
  }): Promise<StorageBrowserSession | null>;
}

export function descriptorPresentation(type: StorageProviderType | undefined): StorageBrowserPresentation | undefined {
  if (!type) return undefined;
  return {
    label: type.label,
    icon: type.icon,
    ...(type.browser ?? {}),
  };
}

export function openObjectTargetBrowserSession(
  provider: StorageProvider,
  name: string,
  target: RegisteredObjectTarget,
  presentation?: StorageBrowserPresentation,
): StorageBrowserSession {
  const { profile, client } = target;
  const base = profile.prefix ? profile.prefix + "/" : "";
  return {
    name,
    provider,
    presentation: presentation ?? descriptorPresentation(defaultStorageProviderDescriptor(provider)),
    async list(folder, cursor, signal) {
      if (folder && (!objectBrowserKey(folder, true) || !folder.startsWith(base))) invalidBrowsePath();
      const current = folder || base;
      let prefix = base;
      const path = current
        .slice(base.length)
        .split("/")
        .filter(Boolean)
        .map((part) => {
          prefix += part + "/";
          return { name: part, id: prefix };
        });
      return {
        location: [profile.bucket, profile.prefix].filter(Boolean).join("/"),
        path,
        parent: path.at(-2)?.id ?? "",
        ...(await client.listDirectory(current, cursor, signal)),
      };
    },
    async download(file, signal) {
      if (!file.startsWith(base) || !objectBrowserKey(file)) invalidBrowsePath();
      return { name: file.split("/").at(-1)!, response: await client.browserDownload(file, signal), signal };
    },
  };
}

export function createObjectS3ProtocolAdapter(): StorageProtocolAdapter {
  return {
    id: "object-s3",
    capabilities: objectS3Capabilities,
    async register({ type, input, save }) {
      if (type.registration.mode !== "object-s3") return invalidConfiguration();
      const { id, name, value, field } = parseRegistrationFields(input);
      const bucket = field("bucket", 63),
        region = field("region", 64),
        prefix = field("prefix", 768, true),
        endpoint = field("endpoint", 2048, true) || type.registration.defaultEndpoint.replaceAll("{region}", region);
      if (prefix && prefix.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\")))
        return invalidConfiguration();
      const connection = validateS3Connection({
        endpoint,
        region,
        bucket,
        forcePathStyle: type.registration.allowPathStyle && value.forcePathStyle === true,
      });
      const sessionToken = field("sessionToken", 16384, true);
      const secret = validateS3Credentials({
        accessKeyId: field("accessKeyId", 256),
        secretAccessKey: field("secretAccessKey", 2048),
        ...(sessionToken ? { sessionToken } : {}),
      });
      return save({ ...connection, id, name, prefix, provider: type.id }, secret);
    },
    async openBrowser({ type, connection, objectTarget, browseObjectTarget }) {
      if (!isObjectStorageConnection(connection)) return null;
      const target = await (browseObjectTarget ? browseObjectTarget() : objectTarget());
      if (!target) return null;
      return openObjectTargetBrowserSession(connection.provider, connection.name, target, descriptorPresentation(type));
    },
  };
}

export function createGoogleDriveProtocolAdapter(): StorageProtocolAdapter {
  return {
    id: "google-drive",
    capabilities: oauthDriveCapabilities,
    async beginOAuth({ type, input, origin, session, consent }) {
      if (!consent) throw new ObjectStorageError("storageUnavailable");
      return consent.begin(input, origin, session, type.id);
    },
    async openBrowser({ type, connection, readSecret, signal, runtime }) {
      if (isObjectStorageConnection(connection)) return null;
      const secret = await readSecret();
      const drive = await driveBrowser(secret, runtime.send, { signal, tokens: runtime.driveTokens });
      return {
        name: connection.name,
        provider: connection.provider,
        presentation: descriptorPresentation(type ?? defaultStorageProviderDescriptor(connection.provider)),
        async list(folder, cursor, callSignal) {
          return { location: connection.account, ...(await drive.list(folder, cursor, callSignal)) };
        },
        async download(file, callSignal) {
          return drive.download(file, callSignal);
        },
      };
    },
  };
}

export function enforceBrowserSessionCapabilities(
  session: StorageBrowserSession,
  options: { readonly allowDownload: boolean; readonly allowExternalLinks: boolean },
): StorageBrowserSession {
  return {
    name: session.name,
    provider: session.provider,
    ...(session.presentation ? { presentation: session.presentation } : {}),
    ...(options.allowDownload && session.download ? { download: session.download.bind(session) } : {}),
    async list(folder, cursor, signal) {
      const page = await session.list(folder, cursor, signal);
      if (options.allowDownload && options.allowExternalLinks) return page;
      return {
        ...page,
        entries: page.entries.map((entry) => {
          const { download, openUrl, ...rest } = entry;
          return {
            ...rest,
            ...(options.allowDownload && download !== undefined ? { download } : {}),
            ...(options.allowExternalLinks && openUrl !== undefined ? { openUrl } : {}),
          };
        }),
      };
    },
  };
}

export function findStorageProviderType(
  providers: readonly StorageProviderType[],
  provider: unknown,
): StorageProviderType | undefined {
  if (typeof provider !== "string") return undefined;
  return providers.find(({ id }) => id === provider);
}

export function providerSupportsCapability(
  providers: readonly StorageProviderType[],
  connection: RegisteredStorageConnection,
  capability: StorageCapability,
): boolean {
  const type = findStorageProviderType(providers, connection.provider);
  return storageCapabilityAllowed(connection, capability, type);
}

export function defaultStorageProtocolAdapters(
  extra?: ReadonlyMap<string, StorageProtocolAdapter>,
): Map<string, StorageProtocolAdapter> {
  const adapters = new Map<string, StorageProtocolAdapter>([
    ["object-s3", createObjectS3ProtocolAdapter()],
    ["google-drive", createGoogleDriveProtocolAdapter()],
  ]);
  if (extra) {
    for (const [id, adapter] of extra) adapters.set(id, adapter);
  }
  return adapters;
}
