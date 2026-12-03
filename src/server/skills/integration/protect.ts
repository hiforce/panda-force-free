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
import { SkillRegistryError } from "../errors.js";
import { SkillContractError } from "../../../shared/skills/errors.js";

const managementPolicy = {
  guards: [requireWriteOrigin(() => new RouteIdentityError())],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError) return { status: 403, messageId: "skills.identityRequired" };
      if (error instanceof SkillContractError)
        return {
          status: error.code === "packageTooLarge" ? 413 : 400,
          messageId: "skills.invalidInput",
          code: error.code,
        };
      if (error instanceof SkillRegistryError) {
        const { code } = error;
        const status =
          code === "unavailable" || code === "unsupportedSchema"
            ? 503
            : code === "approvalRequired"
              ? 403
              : code === "notInstalled" || code === "notFound"
                ? 404
                : code === "invalidInput"
                  ? 400
                  : 409;
        return { status, messageId: `skills.${code}`, code };
      }
    },
    invalidBody: { messageId: "skills.invalidInput" },
    fallback: { status: 503, messageId: "skills.unavailable" },
    report: (error) => reportDiagnostic("skill-management", error),
  }),
};

export function withSkillManagementPolicy(routes: OwnedRoute[], owner: (context: RouteContext) => string): Route[] {
  return withRouteOwner(routes, requireRouteIdentity(owner), managementPolicy);
}
