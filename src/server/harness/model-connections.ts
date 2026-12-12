import type { Admission } from "../security/control/admission.js";
import { createHash } from "node:crypto";
import { stableJson } from "../../shared/stable-json.js";
import type { ConnectorSettings, ConnectorView } from "../../shared/connectors/contracts.js";
import { HarnessError, type HarnessModelConnection, type HarnessRuntime } from "../../shared/harness/contracts.js";

export interface ModelConnectorPrincipal {
  readonly owner: string;
  readonly administrator: boolean;
}

export interface ResolvedModelConnector {
  readonly configuration: ConnectorView;
  readonly credentials: ConnectorSettings;
}

/** Narrow capability port decoupling Harness from connector administration and concrete type IDs. */
export interface ModelConnectorSource {
  listByCapability(principal: ModelConnectorPrincipal, capability: "model-api"): Promise<ConnectorView[]>;
  resolveByCapability(
    principal: ModelConnectorPrincipal,
    id: unknown,
    capability: "model-api",
    expectedRevision?: number,
  ): Promise<ResolvedModelConnector>;
}

/** Narrow consumer port exposed to Harness profiles, catalogs and model gateways. */
export interface ModelConnectionResolver {
  readonly admission?: Admission;
  catalog(principal: ModelConnectorPrincipal): Promise<HarnessModelConnection[]>;
  binding(
    principal: ModelConnectorPrincipal,
    id: string,
    protocol: HarnessModelConnection["protocol"],
  ): Promise<string>;
  forRuntime(
    runtime: HarnessRuntime,
    owner: string,
    protocol: HarnessModelConnection["protocol"],
  ): Promise<ResolvedModelConnector>;
}

function scope(view: ConnectorView) {
  return createHash("sha256")
    .update(stableJson([view.id, view.settings]))
    .digest("hex");
}

function eligible(view: ConnectorView): view is ConnectorView & {
  settings: { protocol: HarnessModelConnection["protocol"]; model: string; baseUrl: string };
} {
  return (
    view.enabled &&
    view.verification === "verified" &&
    typeof view.settings.model === "string" &&
    view.settings.model.length > 0 &&
    typeof view.settings.baseUrl === "string" &&
    view.settings.baseUrl.length > 0 &&
    (view.settings.protocol === "responses" || view.settings.protocol === "chat-completions")
  );
}

/** The binding is immutable across native conversation sessions; credential-only rotations do not change it. */
export class HarnessModelConnections implements ModelConnectionResolver {
  constructor(
    private readonly source: ModelConnectorSource,
    readonly admission?: Admission,
  ) {}
  async catalog(principal: ModelConnectorPrincipal): Promise<HarnessModelConnection[]> {
    if (!principal.administrator) return [];
    return (await this.source.listByCapability(principal, "model-api")).filter(eligible).map((entry) => ({
      id: entry.id,
      name: entry.name,
      model: entry.settings.model,
      protocol: entry.settings.protocol,
    }));
  }
  async binding(principal: ModelConnectorPrincipal, id: string, protocol: HarnessModelConnection["protocol"]) {
    const { configuration } = await this.resolve(principal, id);
    if (configuration.settings.protocol !== protocol) throw new HarnessError("invalidInput");
    return scope(configuration);
  }
  async forRuntime(runtime: HarnessRuntime, owner: string, protocol: HarnessModelConnection["protocol"]) {
    if (runtime.access !== "administrators" || !runtime.modelConnectorId || !runtime.modelConnectorScope)
      throw new HarnessError("invalidInput");
    const connection = await this.resolve({ administrator: true, owner }, runtime.modelConnectorId).catch(() => {
      throw new HarnessError("authentication", 409);
    });
    if (
      connection.configuration.settings.protocol !== protocol ||
      scope(connection.configuration) !== runtime.modelConnectorScope
    )
      throw new HarnessError("authentication", 409);
    return connection;
  }
  private async resolve(principal: ModelConnectorPrincipal, id: string) {
    try {
      const connection = await this.source.resolveByCapability(principal, id, "model-api");
      if (!eligible(connection.configuration)) throw new Error("Unavailable model connector");
      return connection;
    } catch {
      throw new HarnessError("invalidInput", 400);
    }
  }
}
