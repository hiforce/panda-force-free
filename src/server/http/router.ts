import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody } from "./body.js";
import type { RouteParameters } from "./route-path.js";
import { respondMethodNotAllowed } from "./respond.js";

export type RouteContext = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params?: RouteParameters;
  json?: Record<string, unknown>;
  /** Present when IDAAS authentication produced a session for this request. */
  idaasSession?: { id: string; identity: unknown; expiresAt: number } | null;
};

export type RouteGuard = (ctx: RouteContext) => void | Promise<void>;

export type Route = {
  /** Exact paths, a predicate, or a matcher returning named parameters. */
  path: string | string[] | ((pathname: string) => boolean | RouteParameters | null);
  /** Allowed method(s); omit to accept any method (legacy behavior of some endpoints). */
  method?: string | string[];
  guards?: readonly RouteGuard[];
  onError?: (ctx: RouteContext, error: unknown) => void | Promise<void>;
  handler: (ctx: RouteContext) => void | Promise<void>;
};

/** Parse only after matching the method and applying any earlier guards. */
export function parseJson(maximum?: number, methods?: string | readonly string[]): RouteGuard {
  const allowed = typeof methods === "string" ? [methods] : methods;
  return async (ctx) => {
    if (allowed && !allowed.includes(ctx.req.method ?? "")) return;
    ctx.json = await readJsonBody(ctx.req, maximum);
  };
}

/** Execute a selected route after the caller has matched its path and method. */
export async function executeMatchedRoute(route: Pick<Route, "guards" | "handler" | "onError">, request: RouteContext) {
  try {
    for (const guard of route.guards ?? []) await guard(request);
    await route.handler(request);
  } catch (error) {
    if (!route.onError) throw error;
    await route.onError(request, error);
  }
}

/**
 * Declarative route table. Returns a dispatcher that answers whether the
 * request was handled; method mismatches get a uniform 405 with Allow.
 */
export function createRouter(routes: Route[]) {
  return async function dispatch(ctx: RouteContext): Promise<boolean> {
    const { pathname } = ctx.url;
    for (const route of routes) {
      const matched =
        typeof route.path === "function"
          ? route.path(pathname)
          : Array.isArray(route.path)
            ? route.path.includes(pathname)
            : route.path === pathname;
      if (!matched) continue;
      if (route.method) {
        const allowed = Array.isArray(route.method) ? route.method : [route.method];
        if (!allowed.includes(ctx.req.method || "")) {
          respondMethodNotAllowed(ctx.res, allowed.join(", "));
          return true;
        }
      }
      const request = typeof matched === "object" ? { ...ctx, params: matched } : ctx;
      await executeMatchedRoute(route, request);
      return true;
    }
    return false;
  };
}
