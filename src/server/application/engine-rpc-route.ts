import { gzipSync } from "node:zlib";
import { CLUSTER_DELIVERY_UNCERTAIN, rpcErrorPayload } from "../../shared/bridge-errors.js";
import { errorCode } from "../../shared/errors.js";
import type { RuntimeServices } from "./runtime-services.js";
import { browserReceiptScope } from "../auth/users/access.js";
import { respondBadRequest } from "../http/respond.js";
import { parseJson, type Route } from "../http/router.js";

/** JSON fallback for the browser engine protocol. Compression retains the existing negotiation. */
export function engineRpcRoute(dispatchBrowserMessage: RuntimeServices["dispatchBrowserMessage"]): Route {
  return {
    path: ["/api/rpc", "/api/engine/respond", "/api/codex/respond"],
    method: "POST",
    guards: [parseJson()],
    onError: respondBadRequest,
    handler: async ({ req, res, url, json: payload, idaasSession }) => {
      if (!payload) throw new Error("Missing verified engine request body");
      const message =
        url.pathname === "/api/rpc"
          ? {
              type: "rpc",
              id: payload.id,
              operationId: payload.operationId,
              method: payload.method,
              params: payload.params || {},
            }
          : {
              type: payload.error ? "engine/error" : "engine/response",
              id: payload.id,
              requestId: payload.requestId,
              result: payload.result,
              error: payload.error,
            };
      const reply = await dispatchBrowserMessage(message, browserReceiptScope(req, idaasSession?.id)).catch(
        (error: unknown) => {
          if (errorCode(error) !== CLUSTER_DELIVERY_UNCERTAIN) throw error;
          return rpcErrorPayload(payload.id, error);
        },
      );
      const body = Buffer.from(JSON.stringify(reply));
      const acceptsGzip = String(req.headers["accept-encoding"] || "")
        .split(",")
        .some((value) => {
          const [encoding, ...params] = value.trim().split(";");
          const quality = params.find((param) => param.trim().startsWith("q="));
          return encoding === "gzip" && (!quality || Number(quality.trim().slice(2)) > 0);
        });
      const compressed = body.length > 1024 && acceptsGzip;
      const payloadBody = compressed ? gzipSync(body) : body;
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        vary: "Accept-Encoding",
        "content-length": payloadBody.length,
        ...(compressed ? { "content-encoding": "gzip" } : {}),
      });
      res.end(payloadBody);
    },
  };
}
