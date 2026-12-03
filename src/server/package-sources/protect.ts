import type { Route, RouteContext } from "../http/router.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  requireWriteOrigin,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../http/route-policy.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { SourceError } from "../../shared/packages/sources/contracts.js";
import { SourceStageError } from "../../shared/packages/stages/contracts.js";

function status(error: SourceStageError | SourceError): number {
  switch (error.code) {
    case "stageNotFound":
      return 404;
    case "stageConflict":
    case "stageBusy":
    case "sourceChanged":
      return 409;
    case "stageCapacity":
    case "sourceRateLimited":
      return 429;
    case "sourceTooLarge":
      return 413;
    case "sourceAccessDenied":
      return 403;
    case "stageUnavailable":
    case "sourceUnavailable":
    case "sourceTimedOut":
      return 503;
    default:
      return 400;
  }
}

export function classifySourceError(error: unknown) {
  if (error instanceof SourceStageError || error instanceof SourceError)
    return { status: status(error), messageId: `sources.${error.code}`, code: error.code };
}

const sourcePolicy = {
  guards: [requireWriteOrigin(() => new RouteIdentityError())],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof RouteIdentityError) return { status: 403, messageId: "sources.identityRequired" };
      return classifySourceError(error);
    },
    invalidBody: { messageId: "sources.stageInvalidInput" },
    fallback: { status: 503, messageId: "sources.stageUnavailable" },
    report: (error) => reportDiagnostic("package-source-api", error),
  }),
};

/** Establish the principal and origin before consuming the provider or the request body. */
export function withSourceRoutePolicy(routes: OwnedRoute[], owner: (context: RouteContext) => string): Route[] {
  return withRouteOwner(routes, requireRouteIdentity(owner), sourcePolicy);
}
