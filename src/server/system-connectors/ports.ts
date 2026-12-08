import type { ConnectorSettings } from "../../shared/connectors/contracts.js";
import type { SystemPluginDefinition } from "../plugins/system-catalog.js";

/** The adapter is selected by trusted application composition, not by submitted instance data. */
export interface SystemConnectorAdapter {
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
