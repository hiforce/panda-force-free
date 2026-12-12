import { ControlFailure } from "../security/control/validation.js";
import { chargeTarget } from "./guarded-agent.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { HarnessRuntime } from "../../shared/harness/contracts.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ModelConnectionResolver } from "./model-connections.js";

const maximumRequest = 32 * 1024 * 1024;
const failure = (status: number) => Response.json({ error: { message: "Model connection unavailable" } }, { status });

/**
 * A private, single-runtime inference endpoint. The native agent sees only a revocable, random
 * session capability, never the upstream credential. This is not a general-purpose HTTP proxy.
 */
export async function openModelGateway(
  connections: ModelConnectionResolver,
  runtime: HarnessRuntime,
  owner: string,
  protocol: "responses" | "chat-completions",
  send: typeof fetch = fetch,
) {
  const initial = await connections.forRuntime(runtime, owner, protocol);
  const model = initial.configuration.settings.model!;
  const token = randomBytes(32).toString("hex");
  const authorization = Buffer.from("Bearer " + token);
  let stopped = false;
  const lifetime = new AbortController();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Long-running inference streams are governed by the Harness turn lifecycle.
    idleTimeout: 0,
    maxRequestBodySize: maximumRequest,
    async fetch(request) {
      if (stopped) return failure(503);
      const supplied = Buffer.from(request.headers.get("authorization") ?? "");
      if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) return failure(401);
      const url = new URL(request.url);
      const route = protocol === "responses" ? "/v1/responses" : "/v1/chat/completions";
      if (
        url.search ||
        (!(request.method === "GET" && url.pathname === "/v1/models") &&
          !(request.method === "POST" && url.pathname === route))
      )
        return failure(404);
      try {
        const current = await connections.forRuntime(runtime, owner, protocol);
        if (current.configuration.settings.model !== model) return failure(409);
        if (request.method === "GET") return Response.json({ object: "list", data: [{ id: model, object: "model" }] });
        if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return failure(415);
        const raw = await request.text();
        if (Buffer.byteLength(raw) > maximumRequest) return failure(413);
        const body: unknown = JSON.parse(raw);
        if (!isRecord(body) || body.model !== model) return failure(400);
        const upstream = current.configuration.settings.baseUrl + route.slice(3);
        await connections.admission?.assert(chargeTarget(owner, runtime));
        const response = await send(upstream, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + current.credentials.apiKey,
            "Content-Type": "application/json",
            Accept: "text/event-stream, application/json",
          },
          body: raw,
          redirect: "error",
          signal: AbortSignal.any([request.signal, lifetime.signal]),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return failure(response.status >= 400 && response.status < 600 ? response.status : 502);
        }
        const contentType = response.headers.get("content-type") ?? "";
        if (!/^(application\/json|text\/event-stream)(?:;|$)/i.test(contentType)) {
          await response.body?.cancel().catch(() => {});
          return failure(502);
        }
        return new Response(response.body, {
          status: response.status,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "no-store",
          },
        });
      } catch (error) {
        return failure(error instanceof HarnessError || error instanceof ControlFailure ? 403 : 502);
      }
    },
  });
  return {
    baseUrl: "http://127.0.0.1:" + server.port + "/v1",
    token,
    model,
    close() {
      if (stopped) return;
      stopped = true;
      lifetime.abort();
      server.stop(true);
    },
  };
}
