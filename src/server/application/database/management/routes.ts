import { executeMatchedRoute, type Route, type RouteContext } from "../../../http/router.js";
import { readJsonBody, RequestBodyError } from "../../../http/body.js";
import { respondJson } from "../../../http/respond.js";
import { matchesRouteOrigin } from "../../../http/route-policy.js";
import type { DatabaseConnectionInput, DatabaseMigrationRequest } from "../../../../shared/database/contracts.js";
import { DatabaseManagementError } from "./errors.js";
import type { DatabaseManagementService } from "./service.js";

const root = "/api/system/database";
const operationPath = /^\/api\/system\/database\/operations\/([^/]+)(?:\/(retry|cancel))?$/;

interface DatabaseManagementRoutes {
  service: DatabaseManagementService;
  owner(context: RouteContext): string;
  administrator(context: RouteContext): boolean;
}

function failure({ res }: RouteContext, error: unknown) {
  if (error instanceof DatabaseManagementError) return respondJson(res, error.status, { error: { code: error.code } });
  if (error instanceof RequestBodyError) {
    return respondJson(res, error.status, { error: { code: "invalidDatabaseConfiguration" } });
  }
  return respondJson(res, 503, { error: { code: "databaseUnavailable" } });
}

async function databaseCommand(context: RouteContext, options: DatabaseManagementRoutes) {
  const { req, res, url } = context;
  const { service } = options;
  const body = await readJsonBody(req, 65536);
  switch (url.pathname) {
    case root + "/test":
      return respondJson(res, 200, await service.test(body as unknown as DatabaseConnectionInput));
    case root + "/plan":
      return respondJson(
        res,
        200,
        await service.plan(options.owner(context), body as unknown as DatabaseConnectionInput),
      );
    case root + "/migrate": {
      if (
        Object.keys(body).some((key) => !["planId", "requestId", "statusToken"].includes(key)) ||
        typeof body.planId !== "string" ||
        typeof body.requestId !== "string" ||
        typeof body.statusToken !== "string"
      )
        throw new DatabaseManagementError("invalidDatabaseConfiguration");
      const result = await service.migrate(options.owner(context), body as unknown as DatabaseMigrationRequest);
      respondJson(res, 202, result);
      service.scheduleRestart(result);
      return;
    }
    case root + "/selection":
      if (body.driver === "sqlite" && Object.keys(body).length === 1)
        return respondJson(res, 200, await service.selectSQLite());
  }
  throw new DatabaseManagementError("operationNotFound", 404);
}

async function requireCurrentOperation(
  context: RouteContext,
  service: DatabaseManagementService,
  id: string,
  current?: string,
) {
  if (!matchesRouteOrigin(context)) throw new DatabaseManagementError("administratorRequired", 403);
  const currentId = current ?? (await service.options.state.read<{ operationId: string }>("", "pending"))?.operationId;
  if (!currentId || currentId !== id) throw new DatabaseManagementError("operationNotFound", 404);
}

function databaseOperationHandler(options: DatabaseManagementRoutes) {
  const { service } = options;
  return async (context: RouteContext, mode: "browser" | "maintenance", current?: string) => {
    const { req, url } = context;
    const match = operationPath.exec(url.pathname);
    if (!match) return false;
    const token = req.headers["x-panda-database-operation"];
    if (typeof token !== "string") return false;
    const id = match[1]!;
    const action = match[2];
    await executeMatchedRoute(
      {
        onError: failure,
        async handler(context) {
          const { req, res } = context;
          if (mode === "maintenance") await requireCurrentOperation(context, service, id, current);
          if (req.method === "GET" && !action) return respondJson(res, 200, await service.operation(id, token));
          if (req.method !== "POST" || !action) throw new DatabaseManagementError("operationNotFound", 404);
          if (!matchesRouteOrigin(context) || (mode === "browser" && !options.administrator(context)))
            throw new DatabaseManagementError("administratorRequired", 403);
          if (Object.keys(await readJsonBody(req, 65536)).length)
            throw new DatabaseManagementError("invalidDatabaseConfiguration");
          const result = action === "retry" ? await service.retry(id, token) : await service.cancel(id, token);
          respondJson(res, 200, result);
          service.scheduleRestart(result);
        },
      },
      context,
    );
    return true;
  };
}

export function databaseManagementRoutes(options: DatabaseManagementRoutes) {
  const operation = databaseOperationHandler(options);
  const routes: Route[] = [
    {
      path: (path) => path === root || path.startsWith(root + "/"),
      method: ["GET", "POST"],
      onError: failure,
      async handler(context) {
        if (await operation(context, "browser")) return;
        const { req, res, url } = context;
        const admin = options.administrator(context);
        if (req.method === "GET" && url.pathname === root)
          return respondJson(res, 200, await options.service.overview(admin));
        if (!admin || !matchesRouteOrigin(context)) throw new DatabaseManagementError("administratorRequired", 403);
        if (req.method !== "POST") throw new DatabaseManagementError("operationNotFound", 404);
        await databaseCommand(context, options);
      },
    },
  ];
  return {
    routes,
    handleCapability: (context: RouteContext, currentOperationId?: string) =>
      operation(context, "maintenance", currentOperationId),
  };
}
