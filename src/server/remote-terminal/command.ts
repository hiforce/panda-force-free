import { Client } from "ssh2";
import type { RemoteConnection, RemoteOutput } from "../../shared/workspace-tools/remote.js";
import { RemoteError } from "./errors.js";
import { sshHostFingerprint } from "./host-key.js";

type Secret = Record<string, unknown>;

// No PTY, forwarding, interactive authentication, or implicit command retries.
export function runRemoteCommand(
  profile: RemoteConnection,
  secret: Secret,
  command: string,
  signal: AbortSignal,
  authorize: () => void,
): Promise<RemoteOutput> {
  return new Promise((resolve, reject) => {
    const client = new Client(),
      chunks: Buffer[] = [];
    let done = false,
      mismatch = false,
      sent = false,
      size = 0,
      truncated = false;
    const finish = (error?: RemoteError, exitCode?: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      client.destroy();
      if (error) return reject(error);
      let output = Buffer.concat(chunks).toString("utf8");
      for (const value of [secret.password, secret.privateKey, secret.passphrase])
        if (typeof value === "string" && value) output = output.replaceAll(value, "[redacted]");
      resolve({ output, truncated, exitCode: exitCode ?? null });
    };
    const stop = () => finish(new RemoteError("commandInterrupted"));
    const timer = setTimeout(stop, 15000);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    const capture = (bytes: Buffer) => {
      const room = 32768 - size;
      if (bytes.length > room) truncated = true;
      if (room > 0) {
        const part = bytes.subarray(0, room);
        size += part.length;
        chunks.push(part);
      }
    };
    client.on("error", (err) =>
      finish(
        new RemoteError(
          mismatch
            ? "hostKeyMismatch"
            : sent
              ? "commandInterrupted"
              : err.level === "client-authentication"
                ? "authenticationFailed"
                : "connectionFailed",
        ),
      ),
    );
    client.once("close", () =>
      finish(new RemoteError(mismatch ? "hostKeyMismatch" : sent ? "commandInterrupted" : "connectionFailed")),
    );
    client.once("ready", () => {
      if (done) return;
      try {
        authorize();
        sent = true;
        client.exec(command, (err, stream) => {
          if (err) return stop();
          if (done) return stream.close();
          stream.on("data", capture);
          stream.stderr.on("data", capture);
          stream.on("error", stop);
          stream.stderr.on("error", stop);
          stream.once("close", (code: unknown) => (typeof code === "number" ? finish(undefined, code) : stop()));
          stream.end();
        });
      } catch {
        finish(new RemoteError(sent ? "commandInterrupted" : "denied"));
      }
    });
    try {
      client.connect({
        host: profile.host,
        port: profile.port,
        username: profile.username,
        readyTimeout: 8000,
        tryKeyboard: false,
        ...(profile.method === "password"
          ? { password: String(secret.password) }
          : { privateKey: String(secret.privateKey) }),
        hostVerifier: (key: Buffer) => {
          mismatch = sshHostFingerprint(key) !== profile.hostKey;
          return !mismatch;
        },
      });
    } catch {
      finish(new RemoteError("connectionFailed"));
    }
  });
}
