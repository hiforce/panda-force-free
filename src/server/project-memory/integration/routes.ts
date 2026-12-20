import { memoryPreferencesPath } from "../../../shared/project-memory/language.js";
import { errorStatus } from "../../../shared/errors.js";
import { HarnessError } from "../../../shared/harness/contracts.js";
import { matchesCookieMutationOrigin } from "../../auth/origin.js";
import { contentAccessProject } from "../../content-access/contracts.js";
import { readJsonBody, RequestBodyError } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { respondHarnessRouteError } from "../../http/harness-route-error.js";
import type { Route, RouteContext } from "../../http/router.js";
import { routePath } from "../../http/route-path.js";
import { MemoryPackageError } from "../pmf.js";
import { memoryPackageUploads } from "../pmf-uploads.js";
import { MemoryMaterialPreviews } from "./material-previews.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { teamRoutes } from "./team-routes.js";
import { uploadsRoutes } from "./package-uploads-routes.js";
import { exportRoutes } from "./package-export-routes.js";
import { importRoutes } from "./package-import-routes.js";
import { materialsRoutes } from "./materials-routes.js";
import { policyRoutes } from "./policy-routes.js";
import { terrainRoutes } from "./terrain-routes.js";

function projectError(context: RouteContext, error: unknown) {
  if (context.res.headersSent) {
    context.res.destroy();
    return;
  }
  if (error instanceof MemoryPackageError) {
    respondJson(context.res, 400, {
      messageId: error.messageId,
      error: error.messageId,
      code: "invalidPackage",
    });
    return;
  }
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const known =
    error instanceof HarnessError
      ? error
      : error instanceof RequestBodyError
        ? new HarnessError(error.status === 413 ? "contextTooLarge" : "invalidInput", error.status)
        : code === "notFound" || code === "forbidden" || errorStatus(error) === 404
          ? new HarnessError("notFound", 404)
          : code === "conflict" || errorStatus(error) === 409
            ? new HarnessError("conflict", 409)
            : error;
  respondHarnessRouteError(context, known);
}

export function projectMemoryRoutes(options: MemoryProjectRoutesOptions): Route[] {
  const uploads = memoryPackageUploads();
  const previews = options.previews ?? new MemoryMaterialPreviews();
  const handlers = new Map<string, (request: MemoryProjectRequest) => Promise<void>>();
  const materials = materialsRoutes(options, previews);
  const terrain = terrainRoutes(options);
  const groups = [
    [["memory-team"], teamRoutes(options)],
    [["memory-upload"], uploadsRoutes(options, uploads)],
    [["memory-export"], exportRoutes(options, previews)],
    [["memory-import", "memory-import-preview", "memory-import-withdraw"], importRoutes(options, uploads)],
    [["memory-materials", "memory-material", "memory-material-preview"], materials.read],
    [["memory-material-copy"], materials.copy],
    [["memory-export-preview"], materials.exportPreview],
    [["memory-policy", "memory-language", "memory-model-review", "memory-index"], policyRoutes(options)],
    [
      ["memory-cleanup"],
      async ({ context, principal, projectId, id }: MemoryProjectRequest) => {
        if (id) throw new HarnessError("notFound", 404);
        if (context.req.method === "GET") {
          const page = Number(context.url.searchParams.get("page") ?? 0);
          if (!Number.isSafeInteger(page) || page < 0) throw new HarnessError("invalidInput");
          respondJson(context.res, 200, await options.memory.cleanup.view(principal.owner, projectId, page));
          return;
        }
        if (context.req.method !== "POST" || !matchesCookieMutationOrigin(context.req))
          throw new HarnessError("forbidden", 403);
        await options.authorize(principal.owner, projectId, "contribute");
        const body = await readJsonBody(context.req, 4096);
        respondJson(context.res, 200, await options.memory.cleanup.command(principal.owner, projectId, body));
      },
    ],
    [["memory-source"], terrain.source],
    [["memory-terrain"], terrain.terrain],
    [["memory"], terrain.catalog],
  ] as const;
  for (const [actions, handler] of groups) for (const action of actions) handlers.set(action, handler);
  return [
    {
      path: memoryPreferencesPath,
      method: ["GET", "PATCH"],
      async handler(context) {
        context.res.setHeader("Cache-Control", "private, no-store");
        const { owner } = options.principal(context);
        if (context.req.method === "GET") {
          respondJson(context.res, 200, await options.memory.policies.preferences(owner));
          return;
        }
        if (!matchesCookieMutationOrigin(context.req)) throw new HarnessError("forbidden", 403);
        const input = await readJsonBody(context.req, 1024);
        respondJson(
          context.res,
          200,
          await options.memory.policies.setPreferences(owner, input.revision, input.language),
        );
      },
      onError(context, error) {
        const known = error instanceof RequestBodyError ? new HarnessError("invalidInput", error.status) : error;
        respondHarnessRouteError(context, known);
      },
    },
    {
      path: routePath("/api/projects/:project/:action/:id?", {
        project: (value) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value),
        action: (value) => handlers.has(value),
        id: (value) => /^[a-f0-9]{64}$/u.test(value),
      }),
      method: ["GET", "PATCH", "POST", "DELETE"],
      onError: projectError,
      async handler(context) {
        const { project, action, id } = context.params ?? {};
        if (!project || !action) throw new HarnessError("notFound", 404);
        const principal = options.principal(context);
        if (!principal.administrator && action !== "memory-team") throw new HarnessError("forbidden", 403);
        const projectId = contentAccessProject(project);
        if (projectId === "personal") throw new HarnessError("notFound", 404);
        const packageWrite =
          action === "memory-upload" ||
          (context.req.method === "POST" &&
            ["memory-import-preview", "memory-import", "memory-import-withdraw", "memory-material-copy"].includes(
              action,
            ));
        await options.authorize(principal.owner, projectId, packageWrite ? "contribute" : "read");
        context.res.setHeader("Cache-Control", "private, no-store");
        await handlers.get(action)!({ context, principal, projectId, action, id });
      },
    },
  ];
}
