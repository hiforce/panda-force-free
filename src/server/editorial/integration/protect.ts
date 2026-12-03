import type { RouteContext } from "../../http/router.js";
import { auditPrincipal } from "../../auth/audit-principal.js";
import { localizedRouteError, requireWriteOrigin } from "../../http/route-policy.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { EditorialError } from "../errors.js";

export function editorialField(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) throw new EditorialError("invalidInput");
  return value.trim();
}
export function editorialOwner(context: RouteContext) {
  try {
    return auditPrincipal(context.idaasSession?.identity);
  } catch {
    throw new EditorialError("unavailable", 503);
  }
}
export const requireEditorialOrigin = requireWriteOrigin(() => new EditorialError("crossOrigin", 403));

export const respondEditorialError = localizedRouteError({
  classify(error) {
    if (error instanceof EditorialError)
      return { status: error.status, messageId: `editorial.${error.code}`, code: error.code };
  },
  invalidBody: { messageId: "editorial.invalidInput" },
  fallback: { status: 503, messageId: "editorial.unavailable" },
  report: (error) => reportDiagnostic("editorial-api", error),
});
