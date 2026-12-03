import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import type { OwnedRoute } from "../../http/route-policy.js";
import { respondJson } from "../../http/respond.js";
import { packageRecord, packageText } from "../../../shared/plugins/validation.js";
import { TEMPLATE_LIBRARY_LIMITS } from "../../../shared/plugins/library.js";
import type { PluginApproval } from "../ports.js";
import type { TemplateLibraryServicePort } from "../library-service.js";
import { withPluginRoutePolicy } from "./protect.js";
/** Authenticated maintenance and preview never invoke a channel publisher. */
export function templateLibraryRoutes(
  library: TemplateLibraryServicePort,
  owner: (context: RouteContext) => string,
): Route[] {
  const id = (url: URL) => packageText(url.searchParams.get("id"), 128);
  const routes: OwnedRoute[] = [
    {
      path: "/api/template-library",
      method: ["GET", "POST"],
      guards: [parseJson(TEMPLATE_LIBRARY_LIMITS.jsonBytes, "POST")],
      handler: async ({ req, res, json }, actor) => {
        if (req.method === "GET") return respondJson(res, 200, await library.snapshot());
        respondJson(res, 201, {
          draft: await library.save(json!, actor),
        });
      },
    },
    {
      path: "/api/template-library/draft",
      method: ["GET", "PUT", "DELETE"],
      guards: [parseJson(TEMPLATE_LIBRARY_LIMITS.jsonBytes + 4096, ["PUT", "DELETE"])],
      handler: async ({ req, res, url, json }, actor) => {
        if (req.method === "GET") return respondJson(res, 200, { draft: await library.detail(id(url)) });
        const input = packageRecord(json!, req.method === "PUT" ? ["definition", "revision"] : ["revision"]);
        if (req.method === "DELETE") {
          await library.remove(id(url), input.revision, actor);
          return respondJson(res, 200, { ok: true });
        }
        respondJson(res, 200, { draft: await library.save(input.definition, actor, id(url), input.revision) });
      },
    },
    {
      path: "/api/template-library/fork",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "version", "fromVersion"]);
        respondJson(res, 201, {
          draft:
            input.fromVersion === undefined
              ? await library.fork(packageText(input.id, 128), packageText(input.version, 14), actor)
              : await library.forkRelease(
                  packageText(input.id, 128),
                  packageText(input.fromVersion, 14),
                  packageText(input.version, 14),
                  actor,
                ),
        });
      },
    },
    {
      path: "/api/template-library/baseline",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "revision", "fixtureId", "digest"]);
        respondJson(res, 200, {
          draft: await library.acceptBaseline(
            packageText(input.id, 128),
            input.revision,
            packageText(input.fixtureId, 80),
            packageText(input.digest, 64),
            actor,
          ),
        });
      },
    },
    {
      path: "/api/template-library/preview",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }) => {
        const input = packageRecord(json!, ["id", "fixtureId"]);
        respondJson(res, 200, await library.preview(packageText(input.id, 128), packageText(input.fixtureId, 80)));
      },
    },
    {
      path: "/api/template-library/validate",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "revision"]);
        respondJson(res, 200, { draft: await library.validate(packageText(input.id, 128), input.revision, actor) });
      },
    },
    {
      path: "/api/template-library/publish",
      method: "POST",
      guards: [parseJson(8192)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "revision", "digest", "approval"]),
          approval = packageRecord(input.approval, ["digest", "expectedRevision", "permissions"]);
        respondJson(res, 201, {
          release: await library.publish(
            packageText(input.id, 128),
            input.revision,
            packageText(input.digest, 64),
            approval as unknown as PluginApproval,
            actor,
          ),
        });
      },
    },
    {
      path: "/api/template-library/release",
      method: "GET",
      handler: async ({ res, url }) =>
        respondJson(res, 200, {
          release: await library.release(id(url), packageText(url.searchParams.get("version"), 14)),
        }),
    },
  ];
  return withPluginRoutePolicy(routes, owner);
}
