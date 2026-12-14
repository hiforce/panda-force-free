import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { utils } from "ssh2";
import { ConnectorError } from "./errors.js";

const run = promisify(execFile);

// A dedicated checkout agent is opted into by the operator. Never inherit a login agent.
// A disconnected or replaced agent must not trigger key generation or identity rotation.
export async function checkoutAgent(directory: string) {
  try {
    if (!isAbsolute(directory)) throw new Error();
    const dir = await lstat(directory).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!dir) return null;
    const managed = await lstat(join(directory, "managed")).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (managed && (!managed.isFile() || managed.uid !== dir.uid)) throw new Error();
    const socket = join(directory, managed ? "sign.sock" : "agent.sock"),
      file = join(directory, "identity.pub");
    if (!dir.isDirectory() || (dir.mode & 0o077) !== 0) throw new Error();
    const [pin, agent] = await Promise.all([lstat(file), lstat(socket)]);
    if (!pin.isFile() || pin.size > 4096 || !agent.isSocket() || pin.uid !== dir.uid || agent.uid !== dir.uid)
      throw new Error();
    const publicKey = (await readFile(file, "utf8")).trim().split(/\s+/).slice(0, 2).join(" ");
    const key = utils.parseKey(publicKey);
    if (key instanceof Error || key.isPrivateKey() || key.type !== "ssh-ed25519") throw new Error();
    const bytes = key.getPublicSSH();
    if (publicKey !== "ssh-ed25519 " + bytes.toString("base64")) throw new Error();
    if (!managed) {
      const { stdout } = await run("ssh-add", ["-L"], {
        env: { PATH: process.env.PATH, SSH_AUTH_SOCK: socket },
        timeout: 3000,
        maxBuffer: 8192,
      });
      if (stdout.trim().split("\n").length !== 1 || stdout.trim().split(/\s+/).slice(0, 2).join(" ") !== publicKey)
        throw new Error();
    }
    const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
    return { socket, managed: !!managed, view: { publicKey, fingerprint, hostAgent: true as const } };
  } catch {
    throw new ConnectorError("unavailable");
  }
}

export function agentCredentials(pair: NonNullable<Awaited<ReturnType<typeof checkoutAgent>>>, id: string) {
  return {
    agentSocket: pair.socket,
    agentPublicKey: pair.view.publicKey,
    ...(pair.managed ? { signingConnector: id } : {}),
  };
}
