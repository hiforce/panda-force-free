import { randomUUID } from "node:crypto";
import type { Route, RouteContext } from "../../http/router.js";
import { readJsonBody, RequestBodyError } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { matchesRequestOrigin } from "../../auth/origin.js";
import { CliError, cliGrantAllowsProject, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import type { CliCredentials } from "../auth/service.js";
import { executeCliCommand, type CliContentCommands } from "../commands.js";
import {
  CLI_TRANSFER_METADATA_BYTES,
  CLI_UPLOADS,
  cliUploadKind,
  CLI_EXPORTS,
  cliExportKind,
} from "../../../shared/cli/transfers.js";
import { readRequestBytes, releaseRequestBytes, RequestBodyError as BinaryBodyError } from "../../request-bytes.js";
import { cliContentError } from "./errors.js";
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
/** This handler runs before browser auth and requires its own registered-client credentials even on loopback. */
export function cliApiRoute(
  credentials: CliCredentials,
  commands: CliContentCommands,
  options: { timeoutMs?: number } = {},
): Route {
  const keys = new Map<string, number>(),
    owners = new Map<string, number>(),
    uploadOwners = new Set<string>(),
    timeoutMs = options.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new CliError("invalidInput");
  return {
    path: (path) => path === "/api/cli/v1" || path.startsWith("/api/cli/v1/"),
    handler: async (context) => {
      const requestId = randomUUID(),
        { req, res, url } = context;
      res.setHeader("cache-control", "no-store");
      const controller = new AbortController(),
        abort = () => {
          if (!res.writableEnded) controller.abort();
        };
      let timer: ReturnType<typeof setTimeout> | undefined;
      req.once("aborted", abort);
      res.once("close", abort);
      try {
        const authorization = req.headers.authorization;
        if (
          req.headers.origin ||
          req.headers.cookie ||
          req.headers["x-panda-cli-protocol"] !== "1" ||
          !authorization?.startsWith("Bearer ") ||
          url.search
        )
          throw new CliError("authenticationRequired", 401);
        if (
          req.method === "GET" &&
          (Number(req.headers["content-length"] || 0) !== 0 || req.headers["transfer-encoding"])
        )
          throw new CliError("invalidInput");
        const client = req.headers["x-panda-client-id"],
          token = authorization.slice(7);
        if (url.pathname === "/api/cli/v1/setup" && req.method === "GET" && client === undefined) {
          timer = deadline(context, controller, requestId, timeoutMs);
          const registration = await credentials.registrationForSetup(token);
          if (!controller.signal.aborted) respondJson(res, 200, { schema: 1, requestId, data: registration });
          return;
        }
        const grant = await credentials.authenticate(client, token);
        timer = deadline(context, controller, requestId, timeoutMs);
        if (url.pathname === "/api/cli/v1/session" && req.method === "GET") {
          const { owner: _owner, ...publicGrant } = grant;
          respondJson(res, 200, { schema: 1, requestId, data: publicGrant });
          return;
        }
        const download = url.pathname === "/api/cli/v1/artifact";
        const upload = url.pathname === "/api/cli/v1/upload";
        if (!download && !upload && url.pathname !== "/api/cli/v1/execute") throw new CliError("notFound", 404);
        if (req.method !== "POST") {
          res.setHeader("allow", "POST");
          res.setHeader("connection", "close");
          respondJson(res, 405, { schema: 1, requestId, error: { code: "invalidInput" } });
          return;
        }
        if (upload && (uploadOwners.size >= 2 || uploadOwners.has(grant.owner))) throw new CliError("limit", 429);
        if ((keys.get(grant.keyId) ?? 0) >= 4 || (owners.get(grant.owner) ?? 0) >= 8) throw new CliError("limit", 429);
        const keyId = grant.keyId;
        keys.set(keyId, (keys.get(keyId) ?? 0) + 1);
        owners.set(grant.owner, (owners.get(grant.owner) ?? 0) + 1);
        if (upload) uploadOwners.add(grant.owner);
        try {
          if (upload) {
            if (!commands.upload) throw new CliError("notFound", 404);
            const kind = cliUploadKind(req.headers["x-panda-upload-kind"]),
              spec = CLI_UPLOADS[kind];
            const project = cliId(req.headers["x-panda-project"]);
            if (
              !cliGrantAllowsProject(grant, project) ||
              !grant.capabilities.includes(spec.capability) ||
              (!spec.scoped && project !== "personal")
            )
              throw new CliError("forbidden", 403);
            if (req.headers["content-type"] !== "application/octet-stream") throw new CliError("invalidInput");
            if (Number(req.headers["content-length"]) > spec.maxBytes + CLI_TRANSFER_METADATA_BYTES + 4)
              throw new CliError("limit", 413);
            let payload;
            try {
              payload = await readRequestBytes(req, spec.maxBytes + CLI_TRANSFER_METADATA_BYTES + 4);
            } catch (error) {
              if (error instanceof BinaryBodyError && error.status === 413) throw new CliError("limit", 413);
              throw error;
            } finally {
              releaseRequestBytes(req);
            }
            if (payload.length < 6) throw new CliError("invalidInput");
            const length = payload.readUInt32BE(0);
            if (!length || length > CLI_TRANSFER_METADATA_BYTES || length + 4 >= payload.length)
              throw new CliError("invalidInput");
            const bytes = payload.subarray(length + 4);
            if (bytes.length > spec.maxBytes) throw new CliError("limit", 413);
            let metadata: unknown;
            try {
              metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(4, 4 + length)));
            } catch {
              throw new CliError("invalidInput");
            }
            const current = await credentials.authenticate(client, token);
            if (!cliGrantAllowsProject(current, project) || !current.capabilities.includes(spec.capability))
              throw new CliError("forbidden", 403);
            controller.signal.throwIfAborted();
            const result = await commands.upload(current.owner, project, kind, metadata, bytes, controller.signal);
            await credentials.authenticate(client, token);
            if (!controller.signal.aborted) respondJson(res, 200, { schema: 1, requestId, data: result });
            return;
          }
          const input = await readJsonBody(req, 1024 * 1024);
          const current = await credentials.authenticate(client, token);
          if (download) {
            const args = cliObject(input, ["schema", "project", "id", "version", "kind", "path", "sha256"]);
            if (args.schema !== 1) throw new CliError("invalidInput");
            const project = cliId(args.project);
            const workspace = args.kind === "workspace";
            const bundle = cliExportKind(args.kind);
            if (bundle && (project !== "personal" || args.path !== undefined)) throw new CliError("invalidInput");
            if (
              (workspace && (args.id !== undefined || args.version !== undefined)) ||
              (!workspace &&
                !bundle &&
                (args.kind !== undefined || args.path !== undefined || args.sha256 !== undefined))
            )
              throw new CliError("invalidInput");
            if (
              !cliGrantAllowsProject(current, project) ||
              !current.capabilities.includes(
                bundle ? CLI_EXPORTS[bundle].capability : workspace ? "workspace:read" : "content:read",
              )
            )
              throw new CliError("forbidden", 403);
            const transport = bundle
              ? commands.exportBundle
              : workspace
                ? commands.workspaceDownload
                : commands.artifact;
            if (!transport) throw new CliError("notFound", 404);
            const artifact = bundle
              ? await commands.exportBundle!(
                  current.owner,
                  bundle,
                  cliText(args.id, 160),
                  cliText(args.version, 128),
                  cliText(args.sha256, 64),
                  controller.signal,
                )
              : workspace
                ? await commands.workspaceDownload!(current.owner, project, args.path, args.sha256, controller.signal)
                : await commands.artifact!(
                    current.owner,
                    project,
                    cliId(args.id),
                    cliText(args.version, 128),
                    controller.signal,
                  );
            await credentials.authenticate(client, token);
            if (controller.signal.aborted) return;
            res.writeHead(200, {
              "content-type": "application/octet-stream",
              "content-length": artifact.bytes.byteLength,
              "x-content-type-options": "nosniff",
              "x-panda-sha256": artifact.sha256,
              "x-panda-request-id": requestId,
            });
            res.end(artifact.bytes);
            return;
          }
          const result = await executeCliCommand(
            current,
            input,
            commands,
            AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
          );
          await credentials.authenticate(client, token);
          if (!controller.signal.aborted) respondJson(res, 200, { schema: 1, requestId, data: result });
        } finally {
          if (upload) uploadOwners.delete(grant.owner);
          for (const [map, id] of [
            [keys, keyId],
            [owners, grant.owner],
          ] as const) {
            const count = (map.get(id) ?? 1) - 1;
            if (count) map.set(id, count);
            else map.delete(id);
          }
        }
      } catch (error) {
        if (!res.writableEnded && !res.destroyed) reject(context, cliContentError(error), requestId);
      } finally {
        clearTimeout(timer);
        req.removeListener("aborted", abort);
        res.removeListener("close", abort);
      }
    },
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
          if (url.search) throw new CliError("invalidInput");
          const owner = options.owner(context);
          if (req.method === "GET") {
            respondJson(res, 200, { clients: await credentials.list(owner) });
            return;
          }
          if (
            !req.headers.origin ||
            !matchesRequestOrigin({
              hostHeader: req.headers.host,
              origin: req.headers.origin,
              fetchSite: req.headers["sec-fetch-site"],
            })
          )
            throw new CliError("forbidden", 403);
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
            await credentials.issue(owner, req.headers.origin, p, async (project) => {
              await options.authorize(owner, project);
              controller.signal.throwIfAborted();
            }),
          );
        } catch (error) {
          if (!res.writableEnded && !res.destroyed) reject(context, error, requestId);
        } finally {
          clearTimeout(timer);
        }
      },
    },
  ];
}
