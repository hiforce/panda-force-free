import { readJsonBody } from "../http/body.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  requireWriteOrigin,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../http/route-policy.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";
import { errorPayload } from "../i18n/error-payload.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { InvalidNotificationRequest, type NotificationCenter } from "./center.js";

export function notificationRoutes(center: NotificationCenter, owner: (context: RouteContext) => string): Route[] {
  const routes: OwnedRoute[] = [
    {
      method: "GET",
      path: "/api/notifications",
      handler: async ({ url, res }, actor) => {
        const params = url.searchParams;
        if ([...params.keys()].some((key) => !["view", "cursor"].includes(key) || params.getAll(key).length !== 1))
          throw new InvalidNotificationRequest();
        const view = params.get("view"),
          cursor = params.get("cursor");
        if (view === "history") return respondJson(res, 200, await center.history(actor, cursor));
        if (view !== "preview" || cursor !== null) throw new InvalidNotificationRequest();
        respondJson(res, 200, await center.preview(actor));
      },
    },
    {
      method: "POST",
      path: "/api/notifications/read",
      handler: async ({ req, res, url }, actor) => {
        const input = await readJsonBody(req, 2048);
        if (
          url.search ||
          !input ||
          typeof input !== "object" ||
          !("source" in input) ||
          !("id" in input) ||
          typeof input.source !== "string" ||
          typeof input.id !== "string" ||
          Object.keys(input).length !== 2
        )
          throw new InvalidNotificationRequest();
        const read = await center.read(actor, input.source, input.id);
        if (!read) return respondJson(res, 404, errorPayload("notifications.notFound"));
        respondJson(res, 200, { read: true });
      },
    },
  ];
  return withRouteOwner(routes, requireRouteIdentity(owner), {
    guards: [requireWriteOrigin(() => new RouteIdentityError())],
    onError: localizedRouteError({
      classify(error) {
        if (error instanceof RouteIdentityError) return { status: 403, messageId: "notifications.identityRequired" };
        if (error instanceof InvalidNotificationRequest)
          return { status: 400, messageId: "notifications.invalidRequest" };
      },
      invalidBody: { messageId: "notifications.invalidRequest" },
      fallback: { status: 503, messageId: "notifications.loadFailed" },
      report: (error) => reportDiagnostic("notifications", error),
    }),
  });
}
