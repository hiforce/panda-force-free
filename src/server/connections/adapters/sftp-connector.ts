import type { SftpConnectorId } from "../../../shared/connections/contracts.js";
import type { ConnectionConnector, ConnectionSecrets } from "../connector-port.js";
import type { RemoteSites } from "../../../shared/connections/remote-files.js";
import { ConnectionError } from "../errors.js";
import { sftpInput, sftpCredential } from "./sftp-input.js";

export function sftpConnector(
  sites: RemoteSites,
  secrets: ConnectionSecrets,
  id: SftpConnectorId = "sftp-site",
): ConnectionConnector {
  return {
    id,
    remoteRecovery: true,
    parse: (value) => sftpInput(value, id),
    roots: () => [],
    credential: sftpCredential,
    ready: (connection) => {
      if (!connection.credentialRevision) throw new ConnectionError("credentialMissing", 409);
      if (connection.trustPending) throw new ConnectionError("trustUnverified", 409);
    },
    target: (input) => {
      if (input.connector !== id || !("host" in input)) throw new ConnectionError("invalidInput");
      return `sftp://${input.username}@${input.host.includes(":") ? "[" + input.host + "]" : input.host}:${input.port}${input.directory.split("/").map(encodeURIComponent).join("/")}`;
    },
    // Saving public configuration performs no remote action; testing requires separately stored credentials.
    inspect: async () => {},
    test: async (owner, connection) => {
      if (connection.connector !== id || !("host" in connection)) throw new ConnectionError("invalidInput");
      const site = await sites.connect(connection, await secrets.read(owner, connection));
      try {
        await site.probe();
        return { capabilities: ["site.publish"], servedPath: connection.directory + "/current", atomicSwitch: true };
      } finally {
        site.close();
      }
    },
  };
}
