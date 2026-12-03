import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { localizedRouteError, requireWriteOrigin, withRoutePolicy } from "../../http/route-policy.js";
import { respondJson } from "../../http/respond.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { DocumentError } from "../../documents/errors.js";
import { SiteProfileError } from "../../../shared/sites/config.js";
import { buildId, BuildError } from "../../../shared/builds/validation.js";
import type { SiteBuildService } from "../service.js";
import { SiteBuildError } from "../errors.js";
import { sitePreviewHeaders, type SiteBuildPreview } from "../preview.js";

const siteBuildPolicy = {
  guards: [requireWriteOrigin(() => new SiteBuildError("crossOrigin", 403))],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof DocumentError) return { status: error.status, messageId: `documents.${error.code}` };
      if (error instanceof SiteProfileError) return { status: 400, messageId: "documents.invalidSourceConfiguration" };
      if (error instanceof SiteBuildError) return { status: error.status, messageId: `builds.${error.code}` };
      if (error instanceof BuildError) return { status: 400, messageId: "builds.invalidInput" };
    },
    invalidBody: { messageId: "builds.invalidInput", status: 400 },
    fallback: { status: 503, messageId: "builds.unavailable" },
    report: (error) => reportDiagnostic("site-builds-api", error),
  }),
};

export function siteBuildRoutes(
  service: SiteBuildService,
  preview: SiteBuildPreview | ((actor: string | undefined) => SiteBuildPreview),
  owner?: (context: RouteContext) => string,
): Route[] {
  const actor = (context: RouteContext) => {
    try {
      return owner?.(context);
    } catch (error) {
      // Legacy build access remains available before profile setup; native records always require an owner.
      if (error instanceof Error && "code" in error && error.code === "identityRequired") return undefined;
      throw error;
    }
  };
  const inspection = (context: RouteContext) => (typeof preview === "function" ? preview(actor(context)) : preview);
  const id = (url: URL) => buildId(url.searchParams.get("id") || "");
  const routes: Route[] = [
    {
      path: "/api/site-builds/pages",
      method: "GET",
      handler: async (context) =>
        respondJson(context.res, 200, { pages: await inspection(context).pages(id(context.url)) }),
    },
    {
      path: "/api/site-builds/availability",
      method: "GET",
      handler: async ({ res }) => respondJson(res, 200, await service.availability()),
    },
    {
      path: "/api/site-builds",
      method: ["GET", "POST"],
      guards: [parseJson(undefined, "POST")],
      handler: async (context) => {
        const { req, res, url, json = {} } = context;
        if (req.method === "GET")
          return respondJson(res, 200, {
            builds: await service.list(
              buildId(url.searchParams.get("space") || ""),
              url.searchParams.get("project") ?? undefined,
              actor(context),
            ),
          });
        respondJson(res, 202, { build: await service.start(json, actor(context)) });
      },
    },
    {
      path: "/api/site-builds/detail",
      method: ["GET", "DELETE"],
      handler: async (context) => {
        const { req, res, url } = context;
        if (req.method === "GET")
          return respondJson(res, 200, {
            build: await service.detail(id(url), actor(context)),
            logs: await service.logs(id(url), actor(context)),
          });
        await service.remove(id(url), actor(context));
        respondJson(res, 200, { ok: true });
      },
    },
    {
      path: "/api/site-builds/cancel",
      method: "POST",
      guards: [parseJson()],
      handler: async (context) => {
        const { res, json: input = {} } = context;
        respondJson(res, 200, { build: await service.cancel(buildId(String(input.id)), actor(context)) });
      },
    },
    {
      path: "/api/site-builds/download",
      method: "GET",
      handler: async (context) => {
        const { res, url } = context;
        const build = id(url),
          bytes = await service.download(build, actor(context));
        res.writeHead(200, {
          "content-type": "application/zip",
          "content-length": String(bytes.length),
          "cache-control": "private, no-store",
          "content-disposition": `attachment; filename="site-${build}.zip"`,
          "x-content-type-options": "nosniff",
        });
        res.end(bytes);
      },
    },
    {
      path: (path) => path.startsWith("/api/site-builds/preview/"),
      method: "GET",
      handler: async (context) => {
        const { res, url } = context;
        const match = /^\/api\/site-builds\/preview\/([^/]+)\/(.*)$/.exec(url.pathname);
        if (!match) throw new SiteBuildError("notFound", 404);
        let path: string;
        try {
          path = decodeURIComponent(match[2]!);
        } catch {
          throw new SiteBuildError("invalidInput");
        }
        const result = await inspection(context).file(buildId(match[1]!), path);
        res.writeHead(200, sitePreviewHeaders(result.type, result.bytes.length));
        res.end(result.bytes);
      },
    },
  ];
  return withRoutePolicy(routes, siteBuildPolicy);
}
