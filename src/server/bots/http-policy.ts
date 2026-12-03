import { BotError } from "../../shared/bots/contracts.js";
import { readJsonBody, RequestBodyError } from "../http/body.js";
import { requireWriteOrigin, type OwnedRoute } from "../http/route-policy.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";

export function requireBotOpen(closed: () => boolean) {
  return () => {
    if (closed()) throw new BotError("unavailable", 503);
  };
}

export function botTaskHttpError({ res }: RouteContext, error: unknown) {
  if (error instanceof BotError && [429, 503].includes(error.status)) res.setHeader("Retry-After", "1");
  respondJson(res, error instanceof BotError ? error.status : 400, {
    error: { code: error instanceof BotError ? error.code : "invalidRequest" },
  });
}

export function botServiceHttpError(
  unavailable: "unavailable" | "integrationUnavailable",
): NonNullable<Route["onError"]> {
  return ({ res }, error) => {
    if (error instanceof BotError) return respondJson(res, error.status, { error: { code: error.code } });
    if (error instanceof RequestBodyError) return respondJson(res, error.status, { error: { code: "invalidInput" } });
    return respondJson(res, 503, { error: { code: unavailable } });
  };
}

const writeOrigin = requireWriteOrigin(() => new BotError("forbidden", 403));

export function botBrowserRoute(
  { handler, ...route }: OwnedRoute,
  options: { closed(): boolean; owner(context: RouteContext): string },
): Route {
  return {
    ...route,
    guards: [requireBotOpen(options.closed)],
    async handler(context) {
      const owner = options.owner(context);
      await writeOrigin(context);
      await handler(context, owner);
    },
  };
}

export function readBotTaskBody({ req }: RouteContext) {
  return readJsonBody(req, 512000);
}
