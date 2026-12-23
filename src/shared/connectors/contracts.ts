/** Installed type definitions have independent identities from user-created connections. */
export const connectorLocales = ["en", "zh-CN", "zh-HK", "zh-TW"] as const;
export type ConnectorLocale = (typeof connectorLocales)[number];
export type ConnectorLocalizedText = Record<ConnectorLocale, string>;
export interface ConnectorChoice {
  value: string;
  label: ConnectorLocalizedText;
}
export interface ConnectorField {
  id: string;
  label: ConnectorLocalizedText;
  group: "settings" | "credentials";
  kind: "text" | "url" | "password" | "multiline" | "select";
  required: boolean;
  options?: ConnectorChoice[];
  when?: { field: string; equals: string };
  hint?: ConnectorLocalizedText;
}
export const connectorActions = ["observe-ssh-host-key", "bind-git-workspace", "checkout-project-code"] as const;
export type ConnectorAction = (typeof connectorActions)[number];

export const connectorCapabilities = ["model-api", "git-workspace", "project-git-checkout"] as const;
export type ConnectorCapability = (typeof connectorCapabilities)[number];

export interface ConnectorTypeView {
  id: string;
  revision: number;
  title: ConnectorLocalizedText;
  description: ConnectorLocalizedText;
  fields: ConnectorField[];
  actions?: ConnectorAction[];
  capabilities?: ConnectorCapability[];
  summaryField?: string;
}
export type ConnectorSettings = Record<string, string>;
export interface ConnectorView {
  containerKeyFingerprint?: string;
  id: string;
  typeId: string;
  revision: number;
  name: string;
  enabled: boolean;
  settings: ConnectorSettings;
  hasCredential: boolean;
  verification: "unverified" | "verified" | "failed";
  checkedAt?: number;
}
export interface ConnectorCatalog {
  types: ConnectorTypeView[];
  connections: ConnectorView[];
}
export interface ContainerPublicKey {
  hostAgent?: boolean;
  publicKey: string;
  fingerprint: string;
}
export interface ConnectorMutation {
  containerKeyFingerprint?: string;
  id: string;
  typeId: string;
  revision: number;
  name: string;
  enabled: boolean;
  settings: ConnectorSettings;
  credentials?: ConnectorSettings;
}
export const systemConnectorsPath = "/api/system/connectors";

export type GitWorkspaceAccess = "read" | "read-write";
export interface GitWorkspaceBindingView {
  id: string;
  revision: number;
  connectorId: string;
  workspace: string;
  projectId?: string;
  relativePath?: string;
  checkoutOnly?: true;
  repository: string;
  access: GitWorkspaceAccess;
  revoked: boolean;
}
export interface GitWorkspaceCatalog {
  available: boolean;
  bindings: GitWorkspaceBindingView[];
}

/** Project code checkouts are independent from stored connector credentials. */
export interface ProjectGitConnectorOption {
  localKeyBinding?: true;
  group?: string;
  needsRepository?: boolean;
  id: string;
  name: string;
  repository: string;
  directoryName: string;
}
export interface ProjectGitCatalog {
  projectId: string;
  available: boolean;
  checkoutOnly?: true;
  connectors: ProjectGitConnectorOption[];
  checkouts: GitWorkspaceBindingView[];
  repositories?: ProjectRepository[];
}
export interface ProjectGitCheckoutJob {
  operation?: RepositoryAction;
  id: string;
  projectId: string;
  connectorId: string;
  directoryName: string;
  access: GitWorkspaceAccess;
  status: "queued" | "running" | "complete" | "failed";
  binding?: GitWorkspaceBindingView;
  error?: string;
}

export type RepositoryAction = "register" | "download" | "pull";
export interface ProjectRepository {
  id: string;
  repository: string;
  connectorId: string;
  directoryName: string;
  access: GitWorkspaceAccess;
  local: "missing" | "ready" | "conflict";
  branch?: string;
  jobId?: string;
  status?: ProjectGitCheckoutJob["status"];
  operation?: RepositoryAction;
  error?: string;
}
