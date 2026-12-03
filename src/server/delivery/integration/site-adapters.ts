import { mapMetadata } from "../../../shared/async-value.js";
import type { RemoteSites } from "../../../shared/connections/remote-files.js";
import type { SitePublicationPlan } from "../../../shared/delivery/contracts.js";
import type { ConnectionSecrets } from "../../connections/connector-port.js";
import type { OwnedConnection } from "../../connections/record-port.js";
import type { LocalPublicationTargets } from "../../connections/target-port.js";
import { LocalSiteDelivery } from "../adapters/local-site.js";
import { SftpSiteDelivery } from "../adapters/sftp-site.js";
import { DeliveryError } from "../errors.js";

export function siteDeliveryAdapters(
  targets: Pick<LocalPublicationTargets, "claim" | "assertOwned">,
  sites: RemoteSites,
  owned: (owner: string, id: string) => OwnedConnection | Promise<OwnedConnection>,
  credentials: ConnectionSecrets,
) {
  const adapters = {
    "local-site": () => new LocalSiteDelivery(targets),
    "sftp-site": (owner: string, plan: SitePublicationPlan) =>
      new SftpSiteDelivery(async () => {
        return mapMetadata(owned(owner, plan.connectionId), async (current) => {
          if (current.connection.connector !== "sftp-site" || current.targetPath + "/current" !== plan.servedPath)
            throw new DeliveryError("conflict", 409);
          let credential: Record<string, unknown>;
          try {
            credential = await credentials.read(owner, current.connection);
          } catch {
            throw new DeliveryError("remoteCredentialUnavailable", 409);
          }
          return sites.connect(current.connection, credential);
        });
      }),
  };
  return (owner: string, plan: SitePublicationPlan) => adapters[plan.connection.connector](owner, plan);
}
