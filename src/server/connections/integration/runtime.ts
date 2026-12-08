import type { RemoteSites } from "../../../shared/connections/remote-files.js";
import type { AccountProviderFactory } from "../accounts/ports.js";
import { localConnector } from "../adapters/local-connector.js";
import { sftpConnector } from "../adapters/sftp-connector.js";
import type { ConnectionSecrets } from "../connector-port.js";
import type { CredentialEncryption } from "../credentials/ports.js";
import { ConnectionRegistry } from "../registry.js";
import { systemPluginCatalog, type SystemPluginDefinition } from "../../plugins/system-catalog.js";
import type { ConnectionConnector } from "../connector-port.js";
import type { LocalPublicationTargets } from "../target-port.js";

export interface PublicationConnectionRuntime {
  targets: LocalPublicationTargets;
  sites: RemoteSites;
  cipher: CredentialEncryption;
  providers: Record<"x", AccountProviderFactory>;
}

export function publicationConnectionRegistry(
  runtime: Pick<PublicationConnectionRuntime, "targets" | "sites">,
  secrets: ConnectionSecrets,
) {
  const adapters = new Map<string, (plugin: SystemPluginDefinition) => ConnectionConnector>([
    ["publication-local", () => localConnector(runtime.targets)],
    ["publication-sftp", () => sftpConnector(runtime.sites, secrets)],
  ]);
  return new ConnectionRegistry(
    systemPluginCatalog().bind(
      "storage",
      new Map(
        Array.from(adapters, ([id, factory]) => [
          id,
          (plugin: SystemPluginDefinition) => {
            const adapter = factory(plugin);
            if (adapter.id !== plugin.typeId) throw new Error("Storage publication plugin identity mismatch");
            return adapter;
          },
        ]),
      ),
      (plugin) => plugin.data.scope === "publication",
    ),
  );
}
