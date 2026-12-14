import type { GitWorkspaceBindings } from "./git-workspace-bindings.js";
import { parseGitEndpoint, type GitEndpointPolicy } from "./git-settings.js";
import { ConnectorError } from "./errors.js";

const operations = ["git-upload-pack", "git-receive-pack"] as const;
const route = /^\/panda-git\/([a-f0-9]{64})\/([a-f0-9]{64})\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const failure = (status: number) =>
  new Response("Git connector unavailable\n", { status, headers: { "Cache-Control": "no-store" } });

/** Git smart HTTP only: the local capability is scoped to one binding, exact repository and operation. */
export function openGitHttpTransport(
  bindings: GitWorkspaceBindings,
  port: number,
  policy: GitEndpointPolicy,
  send: typeof fetch = fetch,
) {
  const lifetime = new AbortController();
  let active = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0,
    maxRequestBodySize: 512 * 1024 * 1024,
    async fetch(request) {
      const url = new URL(request.url);
      const match = route.exec(url.pathname);
      if (!match || active >= 32) return failure(404);
      const [, id, capability, suffix] = match;
      const operation = suffix === "info/refs" ? url.searchParams.get("service") : suffix;
      if (operation !== operations[0] && operation !== operations[1]) return failure(404);
      if (suffix === "info/refs") {
        if (request.method !== "GET" || url.search !== "?service=" + operation) return failure(404);
      } else if (
        request.method !== "POST" ||
        url.search ||
        request.headers.get("content-type") !== "application/x-" + operation + "-request"
      )
        return failure(404);
      active++;
      let transferred = false,
        released = false;
      const release = () => {
        if (!released) {
          released = true;
          active--;
        }
      };
      try {
        const connection = await bindings.resolve(id, capability, "https", operation);
        const { settings } = connection.configuration;
        const endpoint = parseGitEndpoint(settings.repository);
        const pinned = await policy.destination(endpoint);
        const headers = new Headers({
          Authorization:
            "Basic " + Buffer.from(settings.username + ":" + connection.credentials.token).toString("base64"),
          Accept:
            suffix === "info/refs"
              ? "application/x-" + operation + "-advertisement"
              : "application/x-" + operation + "-result",
        });
        const protocol = request.headers.get("git-protocol");
        if (protocol && /^version=[012]$/.test(protocol)) headers.set("Git-Protocol", protocol);
        if (suffix !== "info/refs") headers.set("Content-Type", "application/x-" + operation + "-request");
        const upstream = new URL(settings.repository.replace(/\/$/, "") + "/" + suffix + url.search);
        if (pinned) {
          headers.set("Host", upstream.host);
          upstream.hostname = pinned.host.includes(":") ? "[" + pinned.host + "]" : pinned.host;
          if (upstream.hostname !== pinned.host && upstream.hostname !== "[" + pinned.host + "]")
            throw new ConnectorError("gitEndpoint", 403);
        }
        const response = await send(upstream.href, {
          ...(pinned ? { tls: { serverName: endpoint.host }, keepalive: false, proxy: "" } : {}),
          method: request.method,
          headers,
          ...(request.method === "POST" && request.body ? { body: request.body } : {}),
          redirect: "error",
          signal: AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(30 * 60 * 1000)]),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return failure(response.status === 401 || response.status === 403 ? 403 : 502);
        }
        const expected = "application/x-" + operation + (suffix === "info/refs" ? "-advertisement" : "-result");
        if (response.headers.get("content-type")?.split(";")[0]?.trim() !== expected) {
          await response.body?.cancel().catch(() => {});
          return failure(502);
        }
        const reader = response.body?.getReader();
        if (!reader) return failure(502);
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const next = await reader.read();
              if (next.done) {
                release();
                controller.close();
              } else controller.enqueue(next.value);
            } catch (error) {
              release();
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              release();
            }
          },
        });
        transferred = true;
        return new Response(body, { headers: { "Content-Type": expected, "Cache-Control": "no-store" } });
      } catch (error) {
        return failure(error instanceof ConnectorError ? 403 : 502);
      } finally {
        if (!transferred) release();
      }
    },
  });
  return {
    port: server.port!,
    close() {
      lifetime.abort();
      server.stop(true);
    },
  };
}
