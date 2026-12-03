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
import { CreationError } from "../contracts.js";
import { DocumentError } from "../../documents/errors.js";
import { SkillRegistryError } from "../../skills/errors.js";
import { SkillContractError } from "../../../shared/skills/errors.js";

const creationPolicy = {
  guards: [requireWriteOrigin(() => new RouteIdentityError())],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError) return { status: 403, messageId: "creation.identityRequired" };
      if (error instanceof CreationError) {
        const { code } = error;
        if (code === "runtimeSelectionUnavailable") return { status: 409, messageId: "harness.selectionError", code };
        const status =
          code === "notFound"
            ? 404
            : code === "unavailable"
              ? 503
              : ["conflict", "leaseLost", "updateClosed"].includes(code)
                ? 409
                : 400;
        return { status, messageId: `creation.${code}`, code };
      }
      if (error instanceof SkillContractError)
        return { status: 400, messageId: "creation.unsupportedSkill", code: error.code };
      if (error instanceof SkillRegistryError)
        return {
          status: error.code === "unavailable" ? 503 : 409,
          messageId: "creation.unsupportedSkill",
          code: error.code,
        };
      if (error instanceof DocumentError)
        return { status: error.status, messageId: error.status === 404 ? "creation.notFound" : "creation.conflict" };
    },
    fallback: { status: 503, messageId: "creation.unavailable" },
    invalidBody: { messageId: "creation.invalidInput" },
    report: (error) => reportDiagnostic("creation-request", error),
  }),
};

export function withCreationRoutePolicy(routes: OwnedRoute[], owner: (context: RouteContext) => string): Route[] {
  return withRouteOwner(routes, requireRouteIdentity(owner), creationPolicy);
}
