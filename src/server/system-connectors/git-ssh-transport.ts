import { createHash } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { Client, type ClientChannel } from "ssh2";
import { isRecord } from "../../shared/records.js";
import { encodeGitSshFrame, gitSshFrame, gitSshHeaderLimit } from "../../shared/connectors/git-ssh-wire.js";
import { ConnectorError } from "./errors.js";
import { GitEndpointPolicy, parseGitEndpoint, type GitEndpoint } from "./git-settings.js";
import type { GitWorkspaceBindings } from "./git-workspace-bindings.js";

type Operation = "git-upload-pack" | "git-receive-pack";
function parseCommand(args: unknown) {
  if (
    !Array.isArray(args) ||
    args.length < 2 ||
    args.length > 8 ||
    !args.every((item) => typeof item === "string" && item.length <= 2048)
  )
    throw new ConnectorError("forbidden");
  const command = /^(git-upload-pack|git-receive-pack) '([a-zA-Z0-9_./-]+)'$/.exec(args.at(-1));
  const destination = args.at(-2);
  if (!command || typeof destination !== "string") throw new ConnectorError("forbidden");
  const flags = args.slice(0, -2);
  let port = 22,
    portSet = false,
    protocol = false;
  while (flags.length) {
    const next = flags.shift();
    if (next === "-o" && flags.shift() === "SendEnv=GIT_PROTOCOL" && !protocol) protocol = true;
    else if (next === "-p" && !portSet) {
      const raw = flags.shift();
      if (typeof raw !== "string" || !/^\d{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535)
        throw new ConnectorError("forbidden");
      port = Number(raw);
      portSet = true;
    } else throw new ConnectorError("forbidden");
  }
  return { operation: command[1] as Operation, path: command[2]!, destination, port };
}
function matches(target: GitEndpoint, command: ReturnType<typeof parseCommand>) {
  const expectedPath = target.repository.startsWith("ssh://") ? "/" + target.path : target.path;
  return (
    target.method === "ssh" &&
    command.path === expectedPath &&
    command.destination === target.username + "@" + target.host &&
    command.port === target.port
  );
}

/** Only Git's two pack operations to the pinned repository can cross this loopback-only transport. */
export async function openGitSshTransport(bindings: GitWorkspaceBindings, policy: GitEndpointPolicy, port: number) {
  const active = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (active.size >= 16) {
      socket.destroy();
      return;
    }
    active.add(socket);
    let client: Client | undefined, channel: ClientChannel | undefined;
    let header = Buffer.alloc(0),
      completed = false,
      connected = false;
    const finish = (exit: number) => {
      if (completed) return;
      completed = true;
      socket.setTimeout(0);
      socket.unpipe(channel);
      try {
        channel?.close();
        client?.end();
      } catch {}
      if (!socket.destroyed && socket.writable)
        socket.end(encodeGitSshFrame(gitSshFrame.exit, Buffer.from([exit === 0 ? 0 : 1])));
    };
    socket.on("error", () => finish(1));
    socket.once("close", () => {
      active.delete(socket);
      completed = true;
      channel?.close();
      client?.destroy();
    });
    socket.setTimeout(15000, () => finish(1));
    const begin = async (data: Buffer) => {
      header = Buffer.concat([header, data]);
      if (header.length > gitSshHeaderLimit) return finish(1);
      const newline = header.indexOf(10);
      if (newline < 0) return;
      socket.pause();
      socket.off("data", begin);
      try {
        if (newline !== header.length - 1 || completed) throw new ConnectorError("forbidden");
        const parsed: unknown = JSON.parse(header.toString("utf8"));
        if (!isRecord(parsed) || Object.keys(parsed).some((key) => !["id", "capability", "args"].includes(key)))
          throw new ConnectorError("forbidden");
        const command = parseCommand(parsed.args);
        const connection = await bindings.resolve(parsed.id, parsed.capability, "ssh", command.operation);
        const settings = connection.configuration.settings;
        const target = parseGitEndpoint(settings.repository);
        if (!matches(target, command) || completed || socket.destroyed) throw new ConnectorError("forbidden");
        const relay = await policy.destination(target);
        if (completed || socket.destroyed) return;
        client = new Client();
        let remoteExit = 1;
        client.on("error", () => finish(1));
        client.once("close", () => finish(remoteExit));
        client.once("ready", () => {
          if (completed) return;
          // Command is constructed exclusively from the stored, validated Git repository.
          client!.exec(command.operation + " '" + command.path + "'", (error, stream) => {
            if (error || completed) {
              stream?.close();
              finish(1);
              return;
            }
            channel = stream;
            connected = true;
            socket.setTimeout(10 * 60 * 1000, () => finish(1));
            socket.write(encodeGitSshFrame(gitSshFrame.ready));
            const send = (kind: number, bytes: Buffer) => {
              if (completed) return;
              // SSH channel chunks are normally bounded to ~32 KiB.
              for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
                const piece = bytes.subarray(offset, offset + 64 * 1024);
                if (!socket.write(encodeGitSshFrame(kind, piece))) stream.pause();
              }
            };
            stream.on("data", (bytes: Buffer) => send(gitSshFrame.stdout, bytes));
            stream.stderr.on("data", (bytes: Buffer) => send(gitSshFrame.stderr, bytes));
            socket.on("drain", () => {
              if (!completed) stream.resume();
            });
            stream.on("error", () => finish(1));
            stream.on("exit", (code: number) => {
              remoteExit = code === 0 ? 0 : 1;
            });
            stream.once("close", () => finish(remoteExit));
            socket.pipe(stream);
            socket.resume();
          });
        });
        client.connect({
          host: relay?.host ?? target.host,
          port: relay?.port ?? target.port,
          username: target.username!,
          privateKey: connection.credentials.privateKey,
          readyTimeout: 8000,
          hostVerifier(bytes: Buffer | string) {
            return (
              Buffer.isBuffer(bytes) &&
              "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "") ===
                settings.fingerprint
            );
          },
        });
      } catch {
        finish(1);
      }
    };
    socket.on("data", begin);
    socket.once("end", () => {
      if (!connected) finish(1);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Git SSH transport unavailable");
  }
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of active) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
