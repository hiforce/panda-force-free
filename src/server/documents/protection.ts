import { executeMatchedRoute, type Route, type RouteContext } from "../http/router.js";
import { readJsonBody } from "../http/body.js";
import { localizedRouteError, requireWriteOrigin, withRoutePolicy } from "../http/route-policy.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { DocumentError } from "./errors.js";
import { SiteProfileError } from "../../shared/sites/config.js";

const documentPolicy = {
  guards: [requireWriteOrigin(() => new DocumentError("crossOrigin", 403))],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof SiteProfileError) return { status: 400, messageId: "documents.invalidSourceConfiguration" };
      if (error instanceof DocumentError)
        return { status: error.status, messageId: `documents.${error.code}`, code: error.code };
    },
    invalidBody: { messageId: "documents.invalidInput" },
    fallback: { status: 503, messageId: "documents.unavailable" },
    report: (error) => reportDiagnostic("documents-api", error),
  }),
};

export function withDocumentRoutePolicy(routes: Route[]): Route[] {
  return withRoutePolicy(routes, documentPolicy);
}

export const documentSpaceBodies = {
  importSource: { path: "/api/document-spaces/import", method: "POST", key: "spaceId", maximum: undefined },
  updateTheme: { path: "/api/document-spaces/theme", method: "PUT", key: "id", maximum: 4096 },
  inspectProfile: { path: "/api/document-spaces/source-profile/inspect", method: "POST", key: "id", maximum: 8192 },
} as const;

export async function readDocumentSpaceBody(
  req: RouteContext["req"],
  command: (typeof documentSpaceBodies)[keyof typeof documentSpaceBodies],
) {
  const input = await readJsonBody(req, command.maximum);
  return { input, target: input[command.key] };
}

/** Legacy handlers still use the same guard and error execution as the outer dispatcher. */
export function documentRouteProtection(handler: Route["handler"]): Route["handler"] {
  const execution = { ...documentPolicy, handler };
  return (context) => executeMatchedRoute(execution, context);
}
