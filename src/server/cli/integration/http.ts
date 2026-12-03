import { randomUUID } from "node:crypto";
import { executeMatchedRoute, type Route, type RouteContext } from "../../http/router.js";
import { readJsonBody, RequestBodyError } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { matchesRouteOrigin } from "../../http/route-policy.js";
import { CliError, type CliGrant } from "../../../shared/cli/contracts.js";
import type { CliCredentials } from "../auth/service.js";
import { executeCliCommand, type CliContentCommands } from "../commands.js";
import { cliContentError } from "./errors.js";
import { sendCliArtifact, uploadCliContent, type CliAuthenticate } from "./http-transfers.js";

function reject(context: RouteContext, error: unknown, requestId: string) {
  const known = error instanceof CliError || error instanceof RequestBodyError;
  // Authentication can reject a request before its body is consumed; do not reuse that socket.
  context.res.setHeader("connection", "close");
  respondJson(
    context.res,
    known ? error.status : 503,
    {
      schema: 1,
      requestId,
      error: {
        code:
          error instanceof CliError ? error.code : error instanceof RequestBodyError ? "invalidInput" : "unavailable",
      },
    },
    { "cache-control": "no-store" },
  );
}
function deadline(context: RouteContext, controller: AbortController, requestId: string, timeoutMs: number) {
  return setTimeout(() => {
    controller.abort(new CliError("unavailable", 503));
    const { req, res } = context;
    if (!res.writableEnded && !res.destroyed) {
      if (!req.complete) res.once("finish", () => req.destroy());
      reject(context, new CliError("unavailable", 503), requestId);
    }
  }, timeoutMs);
}
type CliOperation = "execute" | "artifact" | "upload";

class CliRequestReservations {
  private readonly keys = new Map<string, number>();
  private readonly owners = new Map<string, number>();
  private readonly uploadOwners = new Set<string>();

  reserve(grant: CliGrant, operation: CliOperation) {
    const { owner, keyId } = grant;
    const upload = operation === "upload";
    if (upload && (this.uploadOwners.size >= 2 || this.uploadOwners.has(owner))) throw new CliError("limit", 429);
    if ((this.keys.get(keyId) ?? 0) >= 4 || (this.owners.get(owner) ?? 0) >= 8) throw new CliError("limit", 429);
    this.keys.set(keyId, (this.keys.get(keyId) ?? 0) + 1);
    this.owners.set(owner, (this.owners.get(owner) ?? 0) + 1);
    if (upload) this.uploadOwners.add(owner);

    return () => {
      if (upload) this.uploadOwners.delete(owner);
      for (const [map, id] of [
        [this.keys, keyId],
        [this.owners, owner],
      ] as const) {
        const count = (map.get(id) ?? 1) - 1;
        if (count) map.set(id, count);
        else map.delete(id);
      }
    };
  }
}

function credentialHeaders({ req, url }: RouteContext) {
  const authorization = req.headers.authorization;
  if (
    req.headers.origin ||
    req.headers.cookie ||
    req.headers["x-panda-cli-protocol"] !== "1" ||
    !authorization?.startsWith("Bearer ") ||
    url.search
  )
    throw new CliError("authenticationRequired", 401);
  if (req.method === "GET" && (Number(req.headers["content-length"] || 0) !== 0 || req.headers["transfer-encoding"]))
    throw new CliError("invalidInput");
  return { client: req.headers["x-panda-client-id"], token: authorization.slice(7) };
}

function contentOperation(path: string): CliOperation {
  if (path === "/api/cli/v1/execute") return "execute";
  if (path === "/api/cli/v1/artifact") return "artifact";
  if (path === "/api/cli/v1/upload") return "upload";
  throw new CliError("notFound", 404);
}

async function executeContentOperation(
  context: RouteContext,
  operation: CliOperation,
  commands: CliContentCommands,
  grant: CliGrant,
  authenticate: CliAuthenticate,
  requestId: string,
  signal: AbortSignal,
) {
  if (operation === "upload") {
    const result = await uploadCliContent(context.req, commands, grant, authenticate, signal);
    if (!signal.aborted) respondJson(context.res, 200, { schema: 1, requestId, data: result });
    return;
  }
  const input = await readJsonBody(context.req, 1024 * 1024);
  const current = await authenticate();
  if (operation === "artifact") {
    await sendCliArtifact(context.res, commands, current, input, authenticate, requestId, signal);
    return;
  }
  const result = await executeCliCommand(
    current,
    input,
    commands,
    AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  );
  await authenticate();
  if (!signal.aborted) respondJson(context.res, 200, { schema: 1, requestId, data: result });
}

async function handleCliRequest(
  context: RouteContext,
  credentials: CliCredentials,
  commands: CliContentCommands,
  reservations: CliRequestReservations,
  timeoutMs: number,
) {
  const requestId = randomUUID();
  const { req, res, url } = context;
  res.setHeader("cache-control", "no-store");
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded) controller.abort();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  req.once("aborted", abort);
  res.once("close", abort);
  try {
    const { client, token } = credentialHeaders(context);
    if (url.pathname === "/api/cli/v1/setup" && req.method === "GET" && client === undefined) {
      timer = deadline(context, controller, requestId, timeoutMs);
      const registration = await credentials.registrationForSetup(token);
      if (!controller.signal.aborted) respondJson(res, 200, { schema: 1, requestId, data: registration });
      return;
    }
    const authenticate = () => credentials.authenticate(client, token);
    const grant = await authenticate();
    timer = deadline(context, controller, requestId, timeoutMs);
    if (url.pathname === "/api/cli/v1/session" && req.method === "GET") {
      const { owner: _owner, ...publicGrant } = grant;
      respondJson(res, 200, { schema: 1, requestId, data: publicGrant });
      return;
    }
    const operation = contentOperation(url.pathname);
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      res.setHeader("connection", "close");
      respondJson(res, 405, { schema: 1, requestId, error: { code: "invalidInput" } });
      return;
    }
    const release = reservations.reserve(grant, operation);
    try {
      await executeContentOperation(context, operation, commands, grant, authenticate, requestId, controller.signal);
    } finally {
      release();
    }
  } catch (error) {
    if (!res.writableEnded && !res.destroyed) reject(context, cliContentError(error), requestId);
  } finally {
    clearTimeout(timer);
    req.removeListener("aborted", abort);
    res.removeListener("close", abort);
  }
}

/** Runs before browser auth and requires registered-client credentials even on loopback. */
export function cliApiRoute(
  credentials: CliCredentials,
  commands: CliContentCommands,
  options: { timeoutMs?: number } = {},
): Route {
  const reservations = new CliRequestReservations();
  const timeoutMs = options.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new CliError("invalidInput");
  return {
    path: (path) => path === "/api/cli/v1" || path.startsWith("/api/cli/v1/"),
    handler: (context) => handleCliRequest(context, credentials, commands, reservations, timeoutMs),
  };
}
export function cliRegistrationRoutes(
  credentials: CliCredentials,
  options: {
    owner(context: RouteContext): string;
    authorize(owner: string, project: string): Promise<void>;
    timeoutMs?: number;
  },
): Route[] {
  const timeoutMs = options.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new CliError("invalidInput");
  return [
    {
      path: "/api/cli/clients",
      method: ["GET", "POST", "DELETE"],
      handler: async (context) => {
        const requestId = randomUUID(),
          { req, res, url } = context;
        res.setHeader("cache-control", "no-store");
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await executeMatchedRoute(
            {
              onError(context, error) {
                if (!res.writableEnded && !res.destroyed) reject(context, error, requestId);
              },
              async handler() {
                if (url.search) throw new CliError("invalidInput");
                const owner = options.owner(context);
                if (req.method === "GET") {
                  respondJson(res, 200, { clients: await credentials.list(owner) });
                  return;
                }
                const { origin } = req.headers;
                if (!origin || !matchesRouteOrigin(context)) throw new CliError("forbidden", 403);
                timer = deadline(context, controller, requestId, timeoutMs);
                const p = await readJsonBody(req, 16384);
                controller.signal.throwIfAborted();
                if (req.method === "DELETE") {
                  if (Object.keys(p).length !== 1) throw new CliError("invalidInput");
                  await credentials.revoke(owner, p.clientId);
                  respondJson(res, 200, { revoked: true });
                  return;
                }
                respondJson(
                  res,
                  201,
                  await credentials.issue(owner, origin, p, async (project) => {
                    await options.authorize(owner, project);
                    controller.signal.throwIfAborted();
                  }),
                );
              },
            },
            context,
          );
        } finally {
          clearTimeout(timer);
        }
      },
    },
  ];
}
