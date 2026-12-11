import type { RemoteSites } from "../../../shared/connections/remote-files.js";
import type { AccountProviderFactory } from "../accounts/ports.js";
import type { ConnectionSecrets } from "../connector-port.js";
import type { CredentialEncryption } from "../credentials/ports.js";
import type { ConnectionRegistry } from "../registry.js";
import type { LocalPublicationTargets } from "../target-port.js";

export interface PublicationConnectionRuntime {
  targets: LocalPublicationTargets;
  sites: RemoteSites;
  cipher: CredentialEncryption;
  providers: Record<"x", AccountProviderFactory>;
  registry(secrets: ConnectionSecrets): ConnectionRegistry;
}
