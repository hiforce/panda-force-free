import { projectKeyPattern } from "./project-key.js";
import { connect } from "node:net";
import { join, dirname } from "node:path";
import { ConnectorError } from "./errors.js";

/** Send only the existing connector or repository reference. The host chooses the login and pinned server key independently. */
export function openGitSigningLease(socket: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id) && !projectKeyPattern.test(id)) throw new ConnectorError("credentialRequired");
  return new Promise<{ socket: string; close: () => void }>((resolve, reject) => {
    const client = connect(socket);
    const close = () => client.destroy();
    const fail = () => {
      close();
      reject(new ConnectorError("unavailable"));
    };
    client.setTimeout(5000, fail);
    client.on("error", fail);
    client.once("close", () => reject(new ConnectorError("unavailable")));
    client.once("connect", () => client.write(id + "\n"));
    let reply = "";
    client.on("data", (chunk) => {
      reply += chunk.toString();
      if (reply.length > 64) return fail();
      if (!reply.includes("\n")) return;
      if (!/^lease-[a-zA-Z0-9]{6}\n$/.test(reply)) return fail();
      client.setTimeout(0);
      resolve({ socket: join(dirname(socket), reply.trim(), "agent.sock"), close });
    });
  });
}
