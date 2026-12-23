import type {
  ConnectorAction,
  ConnectorCapability,
  ConnectorSettings,
  ConnectorView,
} from "../../shared/connectors/contracts.js";
import type { SystemPluginDefinition } from "../plugins/system-catalog.js";

/** The adapter is selected by trusted application composition, not by submitted instance data. */
export interface SystemConnectorAdapter {
  readonly capabilities?: readonly ConnectorCapability[];
  readonly supportedActions?: readonly ConnectorAction[];
  /** Only operations which authenticate against their exact target may defer credential verification. */
  verifiesAtUse?(settings: ConnectorSettings, capability: ConnectorCapability): boolean;
  normalizeSettings(value: ConnectorSettings): ConnectorSettings;
  normalizeCredentials(settings: ConnectorSettings, value: ConnectorSettings): ConnectorSettings;
  /** An existing credential must not silently follow a changed account or trust boundary. */
  credentialScope(settings: ConnectorSettings): string;
  test(settings: ConnectorSettings, credentials: ConnectorSettings, signal: AbortSignal): Promise<void>;
}
export type ConnectorAdapterFactory = (definition: SystemPluginDefinition) => SystemConnectorAdapter;
export interface ConnectorPrincipal {
  owner: string;
  administrator: boolean;
}

export interface ResolvedConnectorConnection {
  readonly configuration: ConnectorView;
  readonly credentials: ConnectorSettings;
}

/** Narrow capability port consumed by workspace Git bindings without exposing connector administration. */
export interface GitWorkspaceConnectorProvider {
  resolveByCapability(
    principal: ConnectorPrincipal,
    id: unknown,
    capability: "git-workspace" | "project-git-checkout",
    expectedRevision?: number,
  ): Promise<ResolvedConnectorConnection>;
}

/** Narrow capability port consumed by project Git checkout workflows without typeId coupling. */
export interface ProjectGitConnectorProvider {
  gitPublicKey?(principal: ConnectorPrincipal): Promise<{ fingerprint: string } | null>;
  listByCapability(principal: ConnectorPrincipal, capability: "project-git-checkout"): Promise<ConnectorView[]>;
  resolveByCapability(
    principal: ConnectorPrincipal,
    id: unknown,
    capability: "project-git-checkout",
    expectedRevision?: number,
  ): Promise<ResolvedConnectorConnection>;
}
