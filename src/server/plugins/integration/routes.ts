import type { OwnedRoute } from "../../http/route-policy.js";
import { respondJson } from "../../http/respond.js";
import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { PACKAGE_LIMITS, PluginPackageError } from "../../../shared/plugins/contracts.js";
import { packageRecord } from "../../../shared/plugins/validation.js";
import type { PluginApproval, PluginRegistryServicePort } from "../service.js";
import type { PluginExportRef } from "../../../shared/plugins/exports.js";
import { withPluginRoutePolicy } from "./protect.js";
export function pluginRoutes(service: PluginRegistryServicePort, owner: (context: RouteContext) => string): Route[] {
  const routes: OwnedRoute[] = [
    {
      path: "/api/document-packages",
      method: "GET",
      handler: async ({ res }) => respondJson(res, 200, await service.snapshot()),
    },
    {
      path: "/api/document-packages/export",
      method: "GET",
      handler: async ({ res, url }) => {
        const value = await service.exportPackage(url.searchParams.get("id")!, url.searchParams.get("version")!);
        respondJson(res, 200, value.package);
      },
    },
    {
      path: "/api/document-packages/audit",
      method: "GET",
      handler: async ({ res, url }) =>
        respondJson(res, 200, {
          events: await service.audit(
            url.searchParams.has("after") ? Number(url.searchParams.get("after")) : undefined,
          ),
        }),
    },
    {
      path: "/api/document-packages/review",
      method: "POST",
      guards: [parseJson(PACKAGE_LIMITS.jsonBytes)],
      handler: async ({ res, json }) => {
        respondJson(res, 200, await service.review(json!));
      },
    },
    {
      path: "/api/document-packages/review-selection",
      method: "POST",
      guards: [parseJson(PACKAGE_LIMITS.jsonBytes + 4096)],
      handler: async ({ res, json }) => {
        const input = packageRecord(json!, ["package", "selected"]);
        if (!Array.isArray(input.selected)) throw new PluginPackageError("invalidPackage");
        respondJson(res, 200, await service.review(input.package, input.selected));
      },
    },
    {
      path: "/api/document-packages/install",
      method: "POST",
      guards: [parseJson(PACKAGE_LIMITS.jsonBytes + 4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["package", "approval"]),
          approval = packageRecord(input.approval, [
            "digest",
            "expectedRevision",
            "permissions",
            "selected",
            "reviewHash",
          ]);
        const installed = await service.install(input.package, approval as unknown as PluginApproval, actor);
        respondJson(res, 201, { installed, ...(await service.snapshot()) });
      },
    },
    {
      path: "/api/document-packages/state",
      method: "PUT",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "version", "expectedRevision", "enabled"]);
        await service.setEnabled(
          input.id as string,
          input.version as string,
          input.enabled as boolean,
          input.expectedRevision as number,
          actor,
        );
        respondJson(res, 200, await service.snapshot());
      },
    },
    {
      path: "/api/document-packages/exports/state",
      method: "PUT",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "version", "expectedRevision", "export", "enabled"]);
        await service.setExportEnabled(
          input.id as string,
          input.version as string,
          input.export as PluginExportRef,
          input.enabled as boolean,
          input.expectedRevision as number,
          actor,
        );
        respondJson(res, 200, await service.snapshot());
      },
    },
    {
      path: "/api/document-packages/exports/activate",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "version", "expectedRevision", "export"]);
        await service.activateExport(
          input.id as string,
          input.version as string,
          input.export as PluginExportRef,
          input.expectedRevision as number,
          actor,
        );
        respondJson(res, 200, await service.snapshot());
      },
    },
    {
      path: "/api/document-packages/activate",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const input = packageRecord(json!, ["id", "version", "expectedRevision"]);
        await service.activate(input.id as string, input.version as string, input.expectedRevision as number, actor);
        respondJson(res, 200, await service.snapshot());
      },
    },
  ];
  return withPluginRoutePolicy(routes, owner);
}
