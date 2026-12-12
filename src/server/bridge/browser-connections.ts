import { requestsFullAccess, conversationOperation } from "../../shared/privileged-rpc.js";
import { isRecord } from "../../shared/records.js";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";
import type { EngineEnvelope, EngineDriver } from "../../shared/engine/contracts.js";
import type { ProjectVisibility } from "../../shared/engine/types.js";
import { errorStatus } from "../../shared/errors.js";
import type { PasswordAuth } from "../auth/contracts.js";
import type { ClusterWorker } from "../cluster/worker.js";
import type { IdentityAuth, ProjectVisibilityRepository } from "../contracts/runtime.js";
import type { BrowserWire } from "./browser-wire.js";
import { resolveTerminalCwd } from "../terminal/session.js";
import { openLocalTerminal, terminalFrameLimit } from "../terminal/socket.js";
import { openTerminalRelay } from "../terminal/relay.js";
import { browserReceiptScope, sharedWorkspaceAllowed } from "../auth/users/access.js";
import { matchesRequestOrigin } from "../auth/origin.js";
import { REMOTE_TERMINAL_SOCKET } from "../../shared/workspace-tools/remote.js";

function recentCheck(auth: PasswordAuth, req: IncomingMessage) {
  return (method: unknown) => auth.fresh?.(req, conversationOperation(method)) ?? Promise.resolve(true);
}
interface BrowserConnection {
  visibility: ProjectVisibility;
  receiptScope: string;
  fresh: (method: unknown) => Promise<boolean>;
}

interface BrowserClientPorts {
  browserWire: BrowserWire;
  clients: Set<WebSocket>;
  engineDriver: Pick<EngineDriver, "connected">;
  pendingEngineRequests: Map<number | string, EngineEnvelope>;
  handleClient: (client: WebSocket, message: unknown, receiptScope: string) => Promise<void>;
}

function registerBrowserClient(
  client: WebSocket,
  connection: BrowserConnection | undefined,
  { browserWire, clients, engineDriver, handleClient, pendingEngineRequests }: BrowserClientPorts,
) {
  if (!connection) {
    client.terminate();
    return;
  }
  browserWire.register(client, client.protocol === "panda-engine-v1");
  clients.add(client);
  client.send(JSON.stringify({ type: "projects/visibility", ...connection.visibility }));
  client.send(JSON.stringify({ type: "bridge/status", status: engineDriver.connected ? "connected" : "connecting" }));
  for (const payload of pendingEngineRequests.values())
    client.send(browserWire.stringify(client, { type: "engine/request", payload }));
  client.on("message", (raw) => {
    try {
      const message: unknown = JSON.parse(String(raw));
      if (isRecord(message) && requestsFullAccess(message.params)) {
        void connection
          .fresh(message.method)
          .catch(() => false)
          .then((ok) => {
            if (client.readyState !== WebSocket.OPEN) return;
            if (!ok)
              client.send(
                JSON.stringify({
                  type: "rpc/error",
                  id: message.id,
                  error: "auth.challenge",
                  code: "bridge_not_dispatched",
                }),
              );
            else void handleClient(client, message, connection.receiptScope);
          });
      } else void handleClient(client, message, connection.receiptScope);
    } catch (error) {
      client.send(JSON.stringify({ type: "rpc/error", error: String(error) }));
    }
  });
  client.on("close", () => clients.delete(client));
}

function rejectUpgrade(socket: import("node:stream").Duplex, status: number) {
  const body = JSON.stringify({ error: "Authentication required" });
  // Reconnect failures must not trigger browser-native Basic authentication prompts.
  socket.end(
    [
      `HTTP/1.1 ${status} ${status === 503 ? "Service Unavailable" : status === 403 ? "Forbidden" : "Unauthorized"}`,
      "Connection: close",
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"),
  );
}
function trustedTerminal(req: IncomingMessage) {
  return (
    !!req.headers.origin &&
    matchesRequestOrigin({
      hostHeader: req.headers.host,
      origin: req.headers.origin,
      fetchSite: req.headers["sec-fetch-site"],
    })
  );
}
/** Owns authenticated browser sockets, terminal workers and SSE keepalives. */
export function installBrowserConnections({
  server,
  browserWire,
  cluster,
  idaasAuth,
  passwordAuth,
  clients,
  sseClients,
  pendingEngineRequests,
  projectVisibility,
  engineDriver,
  browseRoots,
  defaultCwd,
  handleClient,
  openRemoteTerminal,
  terminalSocket,
  allowLocalTerminal = true,
}: {
  browserWire: BrowserWire;
  cluster?: Pick<ClusterWorker, "verify"> | null;
  idaasAuth: Pick<IdentityAuth, "authenticate" | "watch"> | null;
  clients: Set<WebSocket>;
  sseClients: Set<ServerResponse>;
  pendingEngineRequests: Map<number | string, EngineEnvelope>;
  projectVisibility: Pick<ProjectVisibilityRepository, "snapshot">;
  engineDriver: Pick<EngineDriver, "connected">;
  browseRoots: string[];
  defaultCwd: string;
  server: Server;
  passwordAuth: PasswordAuth & {
    ingress?: Pick<import("../auth/security-ingress.js").SecurityIngress, "socket" | "watch">;
  };
  handleClient: (client: WebSocket, message: unknown, receiptScope: string) => Promise<void>;
  openRemoteTerminal?: (client: WebSocket, request: IncomingMessage, url: URL) => Promise<void>;
  terminalSocket?: string;
  allowLocalTerminal?: boolean;
}) {
  const { ingress } = passwordAuth;
  const terminalSessions = new Map<WebSocket, () => void>();
  const sseKeepalive = keepEventsAlive(sseClients);

  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: { threshold: 1024, serverNoContextTakeover: true, clientNoContextTakeover: true },
  });
  const terminalWss = new WebSocketServer({ noServer: true, maxPayload: terminalFrameLimit });
  const remoteWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const initialConnection = new WeakMap<WebSocket, BrowserConnection>();
  server.on("upgrade", async (req, socket, head) => {
    let pathname: string;
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    let idaasSession: { id: string } | null = null;
    let status = 401;
    let verified = false;
    let passwordVerified = false;
    const remote = pathname === REMOTE_TERMINAL_SOCKET && Boolean(openRemoteTerminal);
    try {
      await cluster?.verify(req, true);
      if (idaasAuth) idaasSession = await idaasAuth.authenticate(req);
      else passwordVerified = await passwordAuth.isAuthorized(req);
      if (passwordVerified && (!sharedWorkspaceAllowed(req) || (ingress && !(await ingress.socket(req))))) {
        status = 403;
        passwordVerified = false;
      }
      if (remote && (!passwordVerified || !trustedTerminal(req))) {
        status = passwordVerified ? 403 : status;
        passwordVerified = false;
        idaasSession = null;
      }
      verified = true;
    } catch (error) {
      status = errorStatus(error, 503);
    }
    if (
      !verified ||
      (pathname !== "/ws" && pathname !== "/terminal" && !remote) ||
      (idaasAuth ? !idaasSession : !passwordVerified)
    ) {
      rejectUpgrade(socket, status);
      return;
    }
    if (socket.destroyed) return;
    const target = remote ? remoteWss : pathname === "/terminal" ? terminalWss : wss;
    target.handleUpgrade(req, socket, head, (client) => {
      if (ingress)
        client.once(
          "close",
          ingress.watch(req, () => client.terminate()),
        );
      const buffered: { data: RawData; binary: boolean }[] = [];
      let bufferedBytes = 0;
      const pendingMessage = (data: RawData, binary: boolean) => {
        bufferedBytes += Array.isArray(data) ? data.reduce((n, p) => n + p.byteLength, 0) : data.byteLength;
        if (buffered.length >= 64 || bufferedBytes > 1024 * 1024) {
          client.terminate();
          return;
        }
        buffered.push({ data, binary });
      };
      client.on("message", pendingMessage);
      void (async () => {
        if (idaasAuth && idaasSession) {
          const unwatch = idaasAuth.watch(idaasSession.id, () => client.terminate());
          client.once("close", unwatch);
        }
        if (!idaasAuth) {
          const unwatch = await passwordAuth.watch(req, () => client.terminate());
          if (client.readyState !== WebSocket.OPEN) {
            unwatch();
            return;
          }
          client.once("close", unwatch);
        }
        if (pathname === "/ws")
          initialConnection.set(client, {
            fresh: recentCheck(passwordAuth, req),
            visibility: await projectVisibility.snapshot(),
            receiptScope: browserReceiptScope(req, idaasSession?.id),
          });
        if (client.readyState !== WebSocket.OPEN) return;
        client.off("message", pendingMessage);
        target.emit("connection", client, req);
        for (const message of buffered) {
          if (client.readyState !== WebSocket.OPEN) break;
          client.emit("message", message.data, message.binary);
        }
      })()
        .catch(() => client.terminate())
        .finally(() => {
          client.off("message", pendingMessage);
          buffered.length = 0;
        });
    });
  });
  remoteWss.on("connection", (client, req) => {
    client.on("error", () => client.terminate());
    void Promise.resolve()
      .then(() => openRemoteTerminal?.(client, req, new URL(req.url!, "http://localhost")))
      .catch(() => client.close(1008));
  });
  wss.on("connection", (client) => {
    registerBrowserClient(client, initialConnection.get(client), {
      browserWire,
      clients,
      engineDriver,
      handleClient,
      pendingEngineRequests,
    });
  });
  terminalWss.on("connection", (client, req) => {
    try {
      if (!terminalSocket && !allowLocalTerminal) {
        client.close(1011, "Terminal unavailable");
        return;
      }
      const url = new URL(req.url || "/terminal", "http://localhost");
      const cwd = resolveTerminalCwd(url.searchParams.get("cwd"), browseRoots, defaultCwd);
      const stop = terminalSocket ? openTerminalRelay(client, terminalSocket, cwd) : openLocalTerminal(client, cwd);
      terminalSessions.set(client, stop);
      client.once("close", () => terminalSessions.delete(client));
    } catch (error) {
      console.error("[panda-force] terminal failed", error);
      client.close(1011, "Terminal unavailable");
      return;
    }
  });

  return {
    close() {
      clearInterval(sseKeepalive);
      for (const client of clients) client.terminate();
      clients.clear();
      for (const client of sseClients) client.end();
      sseClients.clear();
      wss.close();
      for (const [client, stop] of terminalSessions) {
        stop();
        client.terminate();
      }
      terminalSessions.clear();
      terminalWss.close();
      for (const client of remoteWss.clients) client.terminate();
      remoteWss.close();
    },
  };
}

function keepEventsAlive(sseClients: Set<ServerResponse>) {
  const sseKeepalive = setInterval(() => {
    for (const client of sseClients) if (!client.writableEnded) client.write(": keepalive\n\n");
  }, 25_000);
  sseKeepalive.unref();

  return sseKeepalive;
}
