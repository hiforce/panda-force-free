import type { VerifiedSkillPack } from "../../../shared/skills/contracts.js";
import type { Route, RouteContext } from "../../http/router.js";
import { RasterCoverBusyError, RasterCoverRenderer, respondRasterCover } from "../../media/raster-cover.js";
import type { SkillCatalog } from "../catalog/service.js";
import { SkillRegistryError } from "../errors.js";
import { withSkillManagementPolicy } from "./protect.js";
import type { OwnedRoute } from "../../http/route-policy.js";

export function skillArtwork(renderer: RasterCoverRenderer) {
  return async (pack: VerifiedSkillPack) => {
    try {
      const paths = new Set(
        pack.manifest.skills.flatMap((skill) => [
          ...(skill.previews || []),
          ...(skill.cover ? [skill.cover.path] : []),
        ]),
      );
      for (const path of paths) await renderer.render(pack.read(path));
    } catch (error) {
      throw new SkillRegistryError(error instanceof RasterCoverBusyError ? "unavailable" : "invalidInput");
    }
  };
}

export function skillArtworkRoutes(
  catalog: SkillCatalog,
  renderer: RasterCoverRenderer,
  owner: (context: RouteContext) => string,
): Route[] {
  const routes: OwnedRoute[] = [
    {
      path: "/api/skill-packs/cover",
      method: "GET",
      handler: async ({ req, res, url }) => {
        const params = url.searchParams,
          keys = ["id", "version", "digest", "exportId"];
        if (
          [...params.keys()].some((key) => !keys.includes(key)) ||
          keys.some((key) => params.getAll(key).length !== 1)
        )
          throw new SkillRegistryError("invalidInput");
        const started = performance.now(),
          bytes = await catalog.artwork(
            params.get("id"),
            params.get("version"),
            params.get("digest"),
            params.get("exportId"),
          ),
          loaded = performance.now(),
          cover = await renderer.render(bytes);
        res.setHeader(
          "server-timing",
          `cover-read;dur=${(loaded - started).toFixed(1)}, cover-render;dur=${(performance.now() - loaded).toFixed(1)}`,
        );
        respondRasterCover(req, res, cover, { immutable: true });
      },
    },
  ];
  return withSkillManagementPolicy(routes, owner);
}
