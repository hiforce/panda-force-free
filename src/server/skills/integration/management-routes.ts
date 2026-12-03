import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { respondJson } from "../../http/respond.js";
import type { SkillCatalog } from "../catalog/service.js";
import { record } from "../../../shared/skills/manifest/primitives.js";
import { SKILL_BUNDLE_BYTES } from "../../../shared/skills/contracts.js";
import { encodeSkillBundle } from "../storage/codec.js";
import { readSkillUpload } from "./upload.js";
import { withSkillManagementPolicy } from "./protect.js";
import type { OwnedRoute } from "../../http/route-policy.js";

export function skillManagementRoutes(catalog: SkillCatalog, owner: (context: RouteContext) => string): Route[] {
  const routes: OwnedRoute[] = [
    {
      path: "/api/skill-packs/detail",
      method: "GET",
      handler: async ({ res, url }) =>
        respondJson(res, 200, await catalog.detail(url.searchParams.get("id"), url.searchParams.get("version"))),
    },
    {
      path: "/api/skill-packs/export",
      method: "GET",
      handler: async ({ res, url }) => {
        const pack = await catalog.export(url.searchParams.get("id"), url.searchParams.get("version"));
        respondJson(res, 200, JSON.parse(new TextDecoder().decode(encodeSkillBundle(pack))));
      },
    },
    {
      path: "/api/skill-packs/template",
      method: "GET",
      handler: async ({ res, url }) =>
        respondJson(
          res,
          200,
          await catalog.template(
            url.searchParams.get("id"),
            url.searchParams.get("version"),
            url.searchParams.get("exportId"),
          ),
        ),
    },
    {
      path: "/api/skill-packs/review",
      method: "POST",
      guards: [parseJson(2 * SKILL_BUNDLE_BYTES + 4096)],
      handler: async ({ json, res }) => {
        const input = record(json!, ["content", "name", "selected"]);
        const { pack, origin } = await readSkillUpload(input.content, input.name);
        respondJson(
          res,
          200,
          await catalog.review(
            pack,
            origin,
            input.selected === undefined ? pack.manifest.skills.map((item) => item.id) : input.selected,
          ),
        );
      },
    },
    {
      path: "/api/skill-packs/install",
      method: "POST",
      guards: [parseJson(2 * SKILL_BUNDLE_BYTES + 8192)],
      handler: async ({ json, res }, actor) => {
        const input = record(json!, ["content", "name", "approval"]);
        const { pack, origin } = await readSkillUpload(input.content, input.name);
        const installed = await catalog.install(pack, origin, input.approval, actor);
        respondJson(res, 201, await catalog.detail(installed.id, installed.version));
      },
    },
    {
      path: "/api/skill-packs/exports",
      method: "PUT",
      guards: [parseJson(16384)],
      handler: async ({ json, res }, actor) => {
        const installed = await catalog.setExports(json!, actor);
        respondJson(res, 200, await catalog.detail(installed.id, installed.version));
      },
    },
    {
      path: "/api/skill-packs/activate",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) => {
        const installed = await catalog.activate(json!, actor);
        respondJson(res, 200, await catalog.detail(installed.id, installed.version));
      },
    },
    {
      path: "/api/skill-packs/remove",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) => {
        const removed = await catalog.remove(json!, actor);
        respondJson(res, 200, await catalog.detail(removed.id, removed.version));
      },
    },
  ];
  return withSkillManagementPolicy(routes, owner);
}
