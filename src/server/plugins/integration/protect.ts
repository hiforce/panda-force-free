import { RequestBodyError } from "../../http/body.js";
import type { Route, RouteContext } from "../../http/router.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  requireWriteOrigin,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../../http/route-policy.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { PluginPackageError } from "../../../shared/plugins/contracts.js";
import { PluginRegistryError } from "../errors.js";
import { DocumentError } from "../../documents/errors.js";
import { SiteBuildError } from "../../builds/errors.js";
import { BuildError } from "../../../shared/builds/errors.js";
import { ThemeSelectionError } from "../../../shared/presentation/themes.js";

function registryStatus(code: PluginRegistryError["code"]): number {
  switch (code) {
    case "sampleBusy":
      return 429;
    case "invalidLibraryDraft":
      return 400;
    case "libraryStorageFull":
      return 507;
    case "approvalRequired":
    case "identityRequired":
    case "crossOrigin":
      return 403;
    case "packageNotInstalled":
    case "libraryNotFound":
    case "sampleNotFound":
    case "sampleArtifactUnavailable":
    case "exportUnavailable":
      return 404;
    case "packageUnavailable":
    case "unsupportedSchema":
      return 503;
    default:
      return 409;
  }
}

const pluginPolicy = {
  guards: [requireWriteOrigin(() => new PluginRegistryError("crossOrigin"))],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError)
        return { status: 403, messageId: "plugins.identityRequired", code: "identityRequired" };
      if (error instanceof PluginPackageError)
        return {
          status: error.code === "packageTooLarge" ? 413 : 400,
          messageId: `plugins.${error.code}`,
          code: error.code,
        };
      if (error instanceof PluginRegistryError)
        return { status: registryStatus(error.code), messageId: `plugins.${error.code}`, code: error.code };
      if (error instanceof DocumentError)
        return { status: error.status, messageId: `documents.${error.code}`, code: error.code };
      if (error instanceof SiteBuildError)
        return { status: error.status, messageId: `builds.${error.code}`, code: error.code };
      if (error instanceof BuildError)
        return { status: error.status, messageId: "builds.invalidInput", code: error.code };
      if (error instanceof ThemeSelectionError)
        return { status: 404, messageId: "plugins.sampleNotFound", code: "sampleNotFound" };
      if (error instanceof RequestBodyError)
        return {
          status: error.status,
          messageId: error.status === 413 ? "plugins.packageTooLarge" : "plugins.invalidPackage",
        };
    },
    fallback: { status: 503, messageId: "plugins.packageUnavailable" },
    report: (error) => reportDiagnostic("plugins-api", error),
  }),
};

export function withPluginRoutePolicy(routes: OwnedRoute[], owner: (context: RouteContext) => string): Route[] {
  return withRouteOwner(routes, requireRouteIdentity(owner), pluginPolicy);
}
