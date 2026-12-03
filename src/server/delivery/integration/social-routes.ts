import { isMessageId } from "../../../shared/i18n/message-id.js";
import { ConnectionError } from "../../connections/errors.js";
import { DocumentError } from "../../documents/errors.js";
import { respondJson } from "../../http/respond.js";
import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { localizedRouteError, requireWriteOrigin, withRouteOwner, type OwnedRoute } from "../../http/route-policy.js";
import { PublicationError } from "../../publishing/errors.js";
import { DeliveryError } from "../errors.js";
import type { SocialPublicationRouteService } from "./route-ports.js";
const socialPolicy = {
  guards: [requireWriteOrigin(() => new DeliveryError("crossOrigin", 403))],
  onError: localizedRouteError({
    classify(error) {
      if (!(
        error instanceof DeliveryError ||
        error instanceof DocumentError ||
        error instanceof PublicationError ||
        error instanceof ConnectionError
      ))
        return;
      const social = `social.${error.code}`;
      const fallback = `${error instanceof ConnectionError ? "connections" : error instanceof PublicationError ? "publishing" : error instanceof DocumentError ? "documents" : "delivery"}.${error.code}`;
      return {
        status: error.status,
        messageId: isMessageId(social) ? social : isMessageId(fallback) ? fallback : "delivery.unavailable",
      };
    },
    invalidBody: { messageId: "delivery.invalidInput" },
    fallback: { status: 503, messageId: "delivery.unavailable" },
    report: () => console.warn("[social-publication] Request could not be completed"),
  }),
};

export function socialPublicationRoutes(
  service: SocialPublicationRouteService,
  owner: (context: RouteContext) => string,
): Route[] {
  const id = (url: URL, name: string) => url.searchParams.get(name) || "";
  const recoveryRoute = (action: "inspect" | "adopt"): OwnedRoute => ({
    path: `/api/social-publications/recovery/${action}`,
    method: "POST",
    guards: [
      () => {
        if (!service.recovery) throw new DeliveryError("unavailable", 503);
      },
      parseJson(4096),
    ],
    handler: async ({ json, res }, actor) => {
      const input = json!;
      if (action === "inspect") respondJson(res, 200, { evidence: await service.recovery!.inspect(actor, input) });
      else respondJson(res, 200, { publication: await service.recovery!.adopt(actor, input) });
    },
  });
  const routes: OwnedRoute[] = [
    {
      path: "/api/social-publications/successor",
      method: "POST",
      guards: [
        () => {
          if (!service.continuation) throw new DeliveryError("unavailable", 503);
        },
        parseJson(4096),
      ],
      handler: async ({ json, res }, actor) => {
        respondJson(res, 201, {
          publication: await service.continuation!.prepare(actor, json!),
        });
      },
    },
    recoveryRoute("inspect"),
    recoveryRoute("adopt"),
    {
      path: "/api/social-publications/context",
      method: "GET",
      handler: async ({ res, url }, actor) => respondJson(res, 200, await service.context(actor, id(url, "variant"))),
    },
    {
      path: "/api/social-publications",
      method: ["GET", "POST"],
      guards: [parseJson(4096, "POST")],
      handler: async ({ req, json, res, url }, actor) => {
        if (req.method === "GET")
          return respondJson(res, 200, {
            publications: await service.list(actor, id(url, "space"), url.searchParams.get("project") ?? undefined),
          });
        respondJson(res, 201, { publication: await service.prepare(actor, json!) });
      },
    },
    {
      path: "/api/social-publications/detail",
      method: "GET",
      handler: async ({ res, url }, actor) =>
        respondJson(res, 200, { publication: await service.detail(actor, id(url, "kind"), id(url, "id")) }),
    },
    {
      path: "/api/social-publications/article-publish",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) =>
        respondJson(res, 201, {
          publication: await service.prepareArticlePublish(actor, json!),
        }),
    },
    {
      path: "/api/social-publications/submit",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) =>
        respondJson(res, 202, { publication: await service.submit(actor, json!) }),
    },
    {
      path: "/api/social-publications/cancel",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) => {
        const input = json!;
        if (typeof input.id !== "string") throw new DeliveryError("invalidInput");
        respondJson(res, 200, { publication: await service.cancel(actor, input.kind, input.id) });
      },
    },
  ];
  return withRouteOwner(routes, owner, socialPolicy);
}
