import type { Route, RouteContext } from "../../http/router.js";
import { readJsonBody, RequestBodyError } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { requireWriteOrigin, withRouteOwner, type OwnedRoute } from "../../http/route-policy.js";
import { ContentAccessError } from "../contracts.js";
import { DocumentError } from "../../documents/errors.js";

export function contentAccessRoutes(
  service: {
    view(owner: string): unknown;
    grants(actor: string, project: unknown): unknown;
    set(actor: string, value: unknown): Promise<unknown>;
  },
  options: { owner(context: RouteContext): string; report(error: unknown): void },
): Route[] {
  const checkWriteOrigin = requireWriteOrigin(() => new ContentAccessError("forbidden"));
  const routes: OwnedRoute[] = [
    {
      path: "/api/content-access",
      method: "GET",
      handler: async ({ url, res }, actor) => {
        if (url.search) throw new ContentAccessError("invalidInput");
        respondJson(res, 200, await service.view(actor));
      },
    },
    {
      path: "/api/content-access/grants",
      method: ["GET", "PUT"],
      handler: async (context, actor) => {
        const { req, url, res } = context;
        if (req.method === "GET") {
          if (url.searchParams.size !== 1 || url.searchParams.getAll("project").length !== 1)
            throw new ContentAccessError("invalidInput");
          respondJson(res, 200, await service.grants(actor, url.searchParams.get("project")));
          return;
        }
        if (url.search || !req.headers.origin) throw new ContentAccessError("forbidden");
        await checkWriteOrigin(context);
        respondJson(res, 200, await service.set(actor, await readJsonBody(req, 4096)));
      },
    },
  ];
  return withRouteOwner(routes, (context) => options.owner(context), {
    guards: [],
    onError: ({ res }, error) => {
      const code =
        error instanceof ContentAccessError || error instanceof DocumentError
          ? error.code
          : error instanceof RequestBodyError
            ? "invalidInput"
            : "unavailable";
      if (code === "unavailable") options.report(error);
      const statuses: Record<string, number> = {
        invalidInput: 400,
        notFound: 404,
        forbidden: 403,
        conflict: 409,
        unavailable: 503,
      };
      respondJson(res, statuses[code] ?? 503, { code });
    },
  });
}
