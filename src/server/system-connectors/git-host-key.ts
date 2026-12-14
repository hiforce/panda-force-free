import { createHash } from "node:crypto";
import { Client } from "ssh2";
import { ConnectorError } from "./errors.js";
import { GitEndpointPolicy, parseGitEndpoint, trustedHostKey } from "./git-settings.js";

/** Observe only the server's offered public key. Reject the SSH handshake before authentication. */
export function observeGitHostKey(policy: GitEndpointPolicy, repository: unknown, signal: AbortSignal) {
  const target = parseGitEndpoint(repository);
  if (target.method !== "ssh") throw new ConnectorError("invalidInput");
  policy.allows(target);
  return policy.destination(target).then((relay) => {
    signal.throwIfAborted();
    return new Promise<{ hostKey: string; fingerprint: string }>((resolve, reject) => {
      const client = new Client();
      let observed: { hostKey: string; fingerprint: string } | undefined;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", stop);
        client.destroy();
        if (observed && !signal.aborted) resolve(observed);
        else reject(new ConnectorError("verificationFailed"));
      };
      const stop = () => finish();
      signal.addEventListener("abort", stop, { once: true });
      client.on("error", finish);
      client.once("close", finish);
      client.once("ready", finish);
      try {
        client.connect({
          host: relay?.host ?? target.host,
          port: relay?.port ?? target.port,
          username: target.username ?? "git",
          readyTimeout: 8000,
          hostVerifier(bytes: Buffer | string) {
            try {
              if (!Buffer.isBuffer(bytes) || bytes.length < 8 || bytes.length > 8192) return false;
              const size = bytes.readUInt32BE(0);
              if (!size || size > 64 || bytes.length < size + 4) return false;
              const algorithm = bytes.subarray(4, 4 + size).toString("ascii");
              const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
              observed = trustedHostKey(algorithm + " " + bytes.toString("base64"), fingerprint);
            } catch {
              /* An unsupported key is deliberately not offered for trust. */
            }
            return false;
          },
        });
      } catch {
        finish();
      }
    });
  });
}
