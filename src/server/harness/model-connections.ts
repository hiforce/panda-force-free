import { createHash } from "node:crypto";
import { stableJson } from "../../shared/stable-json.js";
import { HarnessError, type HarnessModelConnection, type HarnessRuntime } from "../../shared/harness/contracts.js";
import type { SystemConnectorRegistry } from "../system-connectors/registry.js";
import type { ConnectorPrincipal } from "../system-connectors/ports.js";
import type { ConnectorView } from "../../shared/connectors/contracts.js";

function scope(view: ConnectorView) {
  return createHash("sha256")
    .update(stableJson([view.id, view.settings]))
    .digest("hex");
}

function eligible(
  view: ConnectorView,
): view is ConnectorView & { settings: { protocol: HarnessModelConnection["protocol"]; model: string } } {
  return (
    view.typeId === "model-provider" &&
    view.enabled &&
    view.verification === "verified" &&
    (view.settings.protocol === "responses" || view.settings.protocol === "chat-completions")
  );
}

/** The binding is immutable across native conversation sessions; credential-only rotations do not change it. */
export class HarnessModelConnections {
  constructor(private readonly registry: SystemConnectorRegistry) {}
  async catalog(principal: ConnectorPrincipal): Promise<HarnessModelConnection[]> {
    if (!principal.administrator) return [];
    return (await this.registry.catalog(principal)).connections.filter(eligible).map((entry) => ({
      id: entry.id,
      name: entry.name,
      model: entry.settings.model,
      protocol: entry.settings.protocol,
    }));
  }
  async binding(principal: ConnectorPrincipal, id: string, protocol: HarnessModelConnection["protocol"]) {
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
  private async resolve(principal: ConnectorPrincipal, id: string) {
    try {
      const connection = await this.registry.resolveForUse(principal, id, "model-provider");
      if (!eligible(connection.configuration)) throw new Error("Unavailable model connector");
      return connection;
    } catch {
      throw new HarnessError("invalidInput", 400);
    }
  }
}
