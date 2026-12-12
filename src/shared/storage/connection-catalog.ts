import type { MessageId } from "../i18n/messages.js";

export const storageToolsPath = "/tools/storage";
export const storageConnectionsPath = "/api/system/storage-connections";
export const googleStorageCallbackPath = storageConnectionsPath + "/google/callback";
export const googleStorageCompletePath = storageConnectionsPath + "/google/complete";

export const registeredStorageId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const storageProviderIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
const reservedProviderIds = new Set(["constructor", "prototype", "__proto__"]);

export function isValidStorageProviderId(value: unknown): value is string {
  return typeof value === "string" && storageProviderIdPattern.test(value) && !reservedProviderIds.has(value);
}

export const storageProviders = ["s3", "oss", "google-drive"] as const;
export type BuiltinStorageProvider = (typeof storageProviders)[number];
export type StorageProvider = BuiltinStorageProvider | (string & {});

export const storageLocales = ["en", "zh-CN", "zh-HK", "zh-TW"] as const;
export type StorageLocale = (typeof storageLocales)[number];
export type StorageLocalizedText = Readonly<Record<StorageLocale, string>>;
export type StorageProviderLabel = MessageId | StorageLocalizedText;

export const storageProviderIcons = ["database", "cloud", "folderOpen"] as const;
export type StorageProviderIcon = (typeof storageProviderIcons)[number];

export const storageCapabilities = [
  "direct-registration",
  "oauth-consent",
  "browse",
  "download",
  "external-links",
  "object-read-write",
  "credential-rotation",
] as const;
export type StorageCapability = (typeof storageCapabilities)[number];

export const objectS3Capabilities = [
  "direct-registration",
  "browse",
  "download",
  "object-read-write",
  "credential-rotation",
] as const satisfies readonly StorageCapability[];

export const oauthDriveCapabilities = [
  "oauth-consent",
  "browse",
  "download",
  "external-links",
] as const satisfies readonly StorageCapability[];

export interface StorageDirectField {
  readonly id: string;
  readonly label: StorageProviderLabel;
  readonly kind: "text" | "url" | "password";
  readonly required: boolean;
  readonly maxLength: number;
  readonly secret?: boolean;
}

export type StorageRegistrationPolicy =
  | {
      readonly mode: "object-s3";
      readonly defaultEndpoint: string;
      readonly allowPathStyle: boolean;
      readonly regionPlaceholder?: string;
      readonly endpointPlaceholder?: string;
    }
  | {
      readonly mode: "oauth-consent";
      readonly callbackPath: string;
      readonly completePath: string;
      readonly consentOrigin: string;
      readonly consentPath: string;
      readonly helpMessageId?: MessageId;
    }
  | {
      readonly mode: "custom-direct";
      readonly fields: readonly StorageDirectField[];
    };

export interface StorageBrowserPresentation {
  readonly label?: StorageProviderLabel;
  readonly icon?: StorageProviderIcon;
  readonly rootLabel?: "root" | "myDrive";
  readonly scopeNotice?: "driveScope";
  /** True when folder IDs are opaque provider identifiers rather than hierarchical prefixes. */
  readonly opaqueFolderIds?: boolean;
}

/** Server composition binds validated provider descriptors; storage does not discover plugins dynamically. */
export interface StorageProviderDescriptor {
  readonly id: StorageProvider;
  readonly adapter: string;
  readonly label: StorageProviderLabel;
  readonly icon: StorageProviderIcon;
  readonly capabilities: readonly StorageCapability[];
  readonly registration: StorageRegistrationPolicy;
  readonly browser?: Omit<StorageBrowserPresentation, "label" | "icon">;
  readonly defaultEndpoint?: string;
  readonly allowPathStyle?: boolean;
}
export type StorageProviderType = StorageProviderDescriptor;

export interface RegisteredObjectStorageConnection {
  id: string;
  name: string;
  provider: StorageProvider;
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  forcePathStyle: boolean;
  credentialRevision?: number;
  originalStorage?: "active" | "retained";
  capabilities?: readonly StorageCapability[];
}

export interface RegisteredAccountStorageConnection {
  id: string;
  name: string;
  provider: StorageProvider;
  account: string;
  capabilities?: readonly StorageCapability[];
}

export type RegisteredStorageConnection = RegisteredObjectStorageConnection | RegisteredAccountStorageConnection;

export function isObjectStorageConnection(
  connection: RegisteredStorageConnection,
): connection is RegisteredObjectStorageConnection {
  return "bucket" in connection && typeof connection.bucket === "string";
}

export function isRegistrableStorageProvider(descriptor: StorageProviderDescriptor): boolean {
  return descriptor.registration.mode === "oauth-consent"
    ? descriptor.capabilities.includes("oauth-consent")
    : descriptor.capabilities.includes("direct-registration");
}

const builtinProviderDescriptors: Readonly<Record<BuiltinStorageProvider, StorageProviderDescriptor>> = {
  s3: {
    id: "s3",
    adapter: "object-s3",
    label: "storageConnections.s3Compatible",
    icon: "database",
    capabilities: objectS3Capabilities,
    defaultEndpoint: "https://s3.{region}.amazonaws.com",
    allowPathStyle: true,
    registration: {
      mode: "object-s3",
      defaultEndpoint: "https://s3.{region}.amazonaws.com",
      allowPathStyle: true,
      regionPlaceholder: "us-east-1",
    },
    browser: { rootLabel: "root", opaqueFolderIds: false },
  },
  oss: {
    id: "oss",
    adapter: "object-s3",
    label: "storageConnections.aliyunOss",
    icon: "cloud",
    capabilities: objectS3Capabilities,
    defaultEndpoint: "https://s3.oss-{region}.aliyuncs.com",
    allowPathStyle: false,
    registration: {
      mode: "object-s3",
      defaultEndpoint: "https://s3.oss-{region}.aliyuncs.com",
      allowPathStyle: false,
      regionPlaceholder: "cn-hangzhou",
      endpointPlaceholder: "https://s3.oss-cn-hangzhou.aliyuncs.com",
    },
    browser: { rootLabel: "root", opaqueFolderIds: false },
  },
  "google-drive": {
    id: "google-drive",
    adapter: "google-drive",
    label: "storageConnections.googleDrive",
    icon: "folderOpen",
    capabilities: oauthDriveCapabilities,
    registration: {
      mode: "oauth-consent",
      callbackPath: googleStorageCallbackPath,
      completePath: googleStorageCompletePath,
      consentOrigin: "https://accounts.google.com",
      consentPath: "/o/oauth2/v2/auth",
      helpMessageId: "storageConnections.googleHelp",
    },
    browser: { rootLabel: "myDrive", scopeNotice: "driveScope", opaqueFolderIds: true },
  },
};

export function defaultStorageProviderDescriptor(id: string): StorageProviderDescriptor | undefined {
  if (!Object.hasOwn(builtinProviderDescriptors, id)) return undefined;
  return builtinProviderDescriptors[id as BuiltinStorageProvider];
}

export function storageCapabilityAllowed(
  connection: RegisteredStorageConnection,
  capability: StorageCapability,
  descriptor?: StorageProviderDescriptor,
): boolean {
  const legacy = /^s-[a-f0-9]{40}$/.test(connection.id) && connection.provider === "s3";
  const allowed: readonly StorageCapability[] = descriptor?.capabilities ?? (legacy ? objectS3Capabilities : []);
  return allowed.includes(capability) && (connection.capabilities?.includes(capability) ?? true);
}
