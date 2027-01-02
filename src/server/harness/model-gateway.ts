import { modelPath } from "../../ai-core/index.js";
import { gatewayFailure as failure, relayModel } from "./model-relay.js";
import type { ChargeTarget } from "../security/control/admission.js";
import type { HarnessAgent } from "./ports.js";
import { ControlFailure } from "../security/control/validation.js";
import { chargeTarget } from "./guarded-agent.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { HarnessRuntime } from "../../shared/harness/contracts.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ModelConnectionResolver } from "./model-connections.js";

const maximumRequest = 32 * 1024 * 1024;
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
  const base = { ...chargeTarget(owner, runtime), model };
  let turn: ChargeTarget | undefined;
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
      const target = turn ?? base;
      const supplied = Buffer.from(request.headers.get("authorization") ?? "");
      if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) return failure(401);
      const url = new URL(request.url);
      const route = "/v1" + modelPath(protocol);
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
        return await relayModel({
          admission: connections.admission,
          target,
          signal: AbortSignal.any([request.signal, lifetime.signal]),
          protocol,
          body: raw,
          send: (path, init) => {
            const headers = new Headers(init.headers);
            headers.set("Authorization", "Bearer " + current.credentials.apiKey);
            return send(current.configuration.settings.baseUrl + path, { ...init, headers });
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
    // Each private CLI has one gateway. Bind only the active turn, including its steering calls.
    bind(agent: HarnessAgent): HarnessAgent {
      const gate = connections.admission;
      if (!gate) return agent;
      return {
        initialize: () => agent.initialize(),
        create: (...args) => agent.create(...args),
        load: (...args) => agent.load(...args),
        steering: agent.steering,
        cancel: (session) => agent.cancel(session),
        respondPermission: (...args) => agent.respondPermission(...args),
        close: () => agent.close(),
        async prompt(session, input, emit) {
          if (turn) throw new HarnessError("busy", 409);
          turn = gate.scope({ ...base, projectId: input.projectId });
          try {
            return await agent.prompt(session, input, emit);
          } finally {
            turn = undefined;
          }
        },
      };
    },
    close() {
      if (stopped) return;
      stopped = true;
      lifetime.abort();
      server.stop(true);
    },
  };
}
