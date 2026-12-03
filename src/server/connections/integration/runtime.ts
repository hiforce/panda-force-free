import type { RemoteSites } from "../../../shared/connections/remote-files.js";
import type { AccountProviderFactory } from "../accounts/ports.js";
import { localConnector } from "../adapters/local-connector.js";
import { sftpConnector } from "../adapters/sftp-connector.js";
import type { ConnectionSecrets } from "../connector-port.js";
import type { CredentialEncryption } from "../credentials/ports.js";
import { ConnectionRegistry } from "../registry.js";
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
  return new ConnectionRegistry([localConnector(runtime.targets), sftpConnector(runtime.sites, secrets)]);
}
