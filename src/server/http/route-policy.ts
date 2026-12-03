import { matchesRequestOrigin } from "../../shared/request-origin.js";
import { errorPayload } from "../i18n/error-payload.js";
import { RequestBodyError } from "./body.js";
import { respondJson } from "./respond.js";
import { executeMatchedRoute, type Route, type RouteContext } from "./router.js";
import type { RouteGuard } from "./router.js";

type ErrorHandler = NonNullable<Route["onError"]>;

/** Reads protected by a capability can require origin independently of HTTP method. */
export function matchesRouteOrigin({ req }: RouteContext) {
  return matchesRequestOrigin({
    hostHeader: req.headers.host,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
  });
}

/** Use the route's existing write-origin policy. Cookie and OIDC checks still run at authentication. */
export function requireWriteOrigin(reject: () => Error): RouteGuard {
  return (context) => {
    if (context.req.method !== "GET" && !matchesRouteOrigin(context)) throw reject();
  };
}

interface RouteFailure {
  status: number;
  messageId: string;
  code?: string;
}

/** Map known domain and body errors to their established public envelopes. */
export function localizedRouteError(options: {
  classify(error: unknown): RouteFailure | undefined;
  fallback: RouteFailure;
  invalidBody?: { messageId: string; status?: number };
  report(error: unknown): void;
}): ErrorHandler {
  return ({ res }, error) => {
    let failure = options.classify(error);
    if (!failure && options.invalidBody && error instanceof RequestBodyError) {
      failure = { messageId: options.invalidBody.messageId, status: options.invalidBody.status ?? error.status };
    }
    if (!failure) {
      options.report(error);
      failure = options.fallback;
    }
    const { status, messageId, code } = failure;
    const body = errorPayload(messageId);
    respondJson(res, status, code === undefined ? body : { ...body, code });
  };
}

type RoutePolicy = { guards: readonly RouteGuard[]; onError: ErrorHandler };

/** Group defaults run before per-route guards. The router still checks methods first. */
export function withRoutePolicy(routes: Route[], policy: RoutePolicy): Route[] {
  return routes.map((route) => ({
    ...route,
    guards: [...policy.guards, ...(route.guards ?? [])],
    onError: route.onError ?? policy.onError,
  }));
}

export class RouteIdentityError extends Error {}

/** Adapt owner resolution for routes that return one identity error regardless of the cause. */
export function requireRouteIdentity(owner: (context: RouteContext) => string) {
  return (context: RouteContext) => {
    try {
      return owner(context);
    } catch {
      throw new RouteIdentityError();
    }
  };
}

export type OwnedRoute = Omit<Route, "handler" | "guards"> & {
  guards?: readonly RouteGuard[];
  handler(context: RouteContext, actor: string): void | Promise<void>;
};

/** Group guards must not read the body. Owned routes resolve the actor before route-specific guards. */
export function withRouteOwner(
  routes: OwnedRoute[],
  owner: (context: RouteContext) => string,
  policy: RoutePolicy,
): Route[] {
  return withRoutePolicy(
    routes.map(({ guards, handler, ...route }) => ({
      ...route,
      handler(context) {
        const actor = owner(context);
        if (!guards) return handler(context, actor);
        return executeMatchedRoute({ guards, handler: (request) => handler(request, actor) }, context);
      },
    })),
    policy,
  );
}
