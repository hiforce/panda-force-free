import type { Route, RouteContext } from "../http/router.js";
import { readJsonBody } from "../http/body.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  requireWriteOrigin,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../http/route-policy.js";
import { respondJson, respondReadJson } from "../http/respond.js";
import { SkillWorkspaceError } from "../../shared/skill-workspace/model.js";
import type { SkillWorkspaceService } from "./service.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";

const checkWriteOrigin = requireWriteOrigin(() => new RouteIdentityError());
const workspacePolicy = {
  guards: [],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError) return { status: 403, messageId: "plugins.identityRequired" };
      if (error instanceof SkillWorkspaceError) {
        const { code } = error;
        const status =
          code === "conflict"
            ? 409
            : ["categoryMissing", "skillUnavailable"].includes(code)
              ? 404
              : code === "invalidInput"
                ? 400
                : 503;
        return { status, messageId: `skillWorkspace.${code}`, code };
      }
    },
    invalidBody: { messageId: "skillWorkspace.invalidInput" },
    fallback: { status: 503, messageId: "skillWorkspace.unavailable" },
    report: (error) => reportDiagnostic("skill-workspace", error),
  }),
};

export function skillWorkspaceRoutes(
  service: SkillWorkspaceService,
  owner: (context: RouteContext) => string,
): Route[] {
  const routes: OwnedRoute[] = [
    {
      path: "/api/skill-workspace",
      method: "GET",
      handler: async ({ url, req, res }, actor) => {
        if (
          [...url.searchParams.keys()].some((key) => key !== "view") ||
          url.searchParams.getAll("view").length > 1 ||
          (url.searchParams.has("view") && url.searchParams.get("view") !== "categories")
        )
          throw new SkillWorkspaceError("invalidInput");
        const started = performance.now();
        const snapshot = await service.snapshot(actor, url.searchParams.get("view") === "categories");
        res.setHeader("Server-Timing", `skill-workspace;dur=${(performance.now() - started).toFixed(2)}`);
        respondReadJson(req, res, 200, snapshot);
      },
    },
    {
      path: "/api/skill-workspace/commands",
      method: "POST",
      handler: async (context, actor) => {
        await checkWriteOrigin(context);
        const { url, req, res } = context;
        if (url.search) throw new SkillWorkspaceError("invalidInput");
        respondJson(res, 200, await service.change(actor, await readJsonBody(req, 128 * 1024)));
      },
    },
    {
      path: "/api/skill-workspace/skill",
      method: "GET",
      handler: async ({ url, res }, actor) => {
        if ([...url.searchParams.keys()].some((key) => key !== "key") || url.searchParams.getAll("key").length !== 1)
          throw new SkillWorkspaceError("invalidInput");
        respondJson(res, 200, await service.skill(actor, url.searchParams.get("key")));
      },
    },
  ];
  return withRouteOwner(routes, requireRouteIdentity(owner), workspacePolicy);
}
