import type { Route, RouteContext } from "../../http/router.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  requireWriteOrigin,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../../http/route-policy.js";
import type { MessageId } from "../../../shared/i18n/messages.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { PortableTemplateError } from "../../../shared/templates/portable/errors.js";
import { PortableRegistryError } from "../portable/errors.js";
import { classifySourceError } from "../../package-sources/protect.js";
import { DocumentError } from "../../documents/errors.js";
import { NativeThemeError } from "../../../shared/templates/native/contracts.js";
import { SiteBuildError } from "../../builds/errors.js";
import { classifyNativeSlidesError } from "./native-slides-errors.js";

const nativeThemeFailures: Record<NativeThemeError["code"], { status: number; messageId: MessageId }> = {
  invalidInput: { status: 400, messageId: "plugins.invalidPackage" },
  notFound: { status: 404, messageId: "plugins.packageUnavailable" },
  busy: { status: 409, messageId: "sources.stageBusy" },
  unavailable: { status: 503, messageId: "plugins.packageUnavailable" },
  conflict: { status: 409, messageId: "plugins.registryConflict" },
  immutableVersion: { status: 409, messageId: "plugins.immutableVersion" },
  reviewChanged: { status: 409, messageId: "plugins.reviewChanged" },
  executionNotApproved: { status: 403, messageId: "templates.nativeApprovalRequired" },
  disabled: { status: 403, messageId: "plugins.packageDisabled" },
  storageFull: { status: 429, messageId: "templates.nativeStorageFull" },
  incompleteSource: { status: 400, messageId: "templates.nativeSourceIncomplete" },
  exportTooLarge: { status: 413, messageId: "templates.nativeExportTooLarge" },
};

const portableRegistryLabels: Partial<Record<PortableRegistryError["code"], MessageId>> = {
  immutableVersion: "plugins.immutableVersion",
  reviewChanged: "plugins.reviewChanged",
  templateDisabled: "plugins.packageDisabled",
  draftConflict: "templates.draftConflict",
  draftNotFound: "templates.draftNotFound",
  unsupportedAuthoring: "templates.unsupportedAuthoring",
};

function classifyPortableTemplateError(error: unknown) {
  if (error instanceof PortableTemplateError) {
    const { code } = error;
    const messageId =
      code === "unknownPlaceholder"
        ? "templates.unknownPlaceholder"
        : code === "invalidParameters"
          ? "templates.invalidApplicationValues"
          : "plugins.invalidPackage";
    return { status: code === "packageTooLarge" ? 413 : 400, messageId, code };
  }
  if (error instanceof PortableRegistryError && error.code !== "unavailable") {
    const { code } = error;
    const status = ["invalidInput", "unsupportedAuthoring"].includes(code)
      ? 400
      : ["notInstalled", "draftNotFound"].includes(code)
        ? 404
        : code === "templateDisabled"
          ? 403
          : 409;
    const messageId =
      portableRegistryLabels[code] || (status === 400 ? "plugins.invalidPackage" : "plugins.registryConflict");
    return { status, messageId, code };
  }
}

const templatePolicy = {
  guards: [requireWriteOrigin(() => new RouteIdentityError())],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError) return { status: 403, messageId: "plugins.identityRequired" };
      const slides = classifyNativeSlidesError(error);
      if (slides) return slides;
      if (error instanceof SiteBuildError)
        return { status: error.status, messageId: "builds." + error.code, code: error.code };
      if (error instanceof NativeThemeError) return { ...nativeThemeFailures[error.code], code: error.code };
      if (error instanceof DocumentError) return { status: error.status, messageId: `documents.${error.code}` };
      const source = classifySourceError(error);
      if (source) return source;
      return classifyPortableTemplateError(error);
    },
    invalidBody: { messageId: "plugins.invalidPackage" },
    fallback: { status: 503, messageId: "plugins.packageUnavailable" },
    report: (error) => reportDiagnostic("template-management-api", error),
  }),
};

/** Template operations share origin checks, principal establishment and closed error responses. */
export function withTemplateManagementPolicy(routes: OwnedRoute[], owner: (context: RouteContext) => string): Route[] {
  return withRouteOwner(routes, requireRouteIdentity(owner), templatePolicy);
}
