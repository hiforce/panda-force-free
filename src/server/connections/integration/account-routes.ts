import { DocumentError } from "../../documents/errors.js";
import { respondJson } from "../../http/respond.js";
import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { localizedRouteError, requireWriteOrigin, withRouteOwner, type OwnedRoute } from "../../http/route-policy.js";
import { readRequestBytes } from "../../security/request-bytes.js";
import { accountInput, accountUpdate } from "../accounts/input.js";
import type { SocialAccountService } from "../accounts/service.js";
import type { AwaitablePublicationStore } from "../async-ports.js";
import { CredentialError } from "../../security/crypto/errors.js";
import { ConnectionError } from "../errors.js";
import { OAuthError } from "../../security/oauth/errors.js";
import type { OAuthConsent } from "../oauth/service.js";
import { connectionId, connectionVersion } from "../validation.js";
import { sendConsentResult } from "./consent-page.js";
const callbackPath = "/api/publication-accounts/x/callback";
function callbackMatches(context: RouteContext, callback: string) {
  let url: URL;
  try {
    url = new URL(callback);
  } catch {
    throw new OAuthError("invalidCallback");
  }
  if (
    url.host.toLowerCase() !== context.req.headers.host?.toLowerCase() ||
    url.pathname !== callbackPath ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new OAuthError("invalidCallback");
}
function resultRedirect(context: RouteContext, id?: string) {
  context.res.writeHead(303, {
    location: "/api/publication-accounts/authorization-result" + (id ? "?id=" + encodeURIComponent(id) : ""),
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  context.res.end();
}
const accountPolicy = {
  guards: [requireWriteOrigin(() => new ConnectionError("identityRequired", 403))],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof OAuthError)
        return {
          status:
            error.code === "authorizationRateLimited" ? 429 : error.code === "authorizationUnavailable" ? 503 : 409,
          messageId: `accounts.${error.code}`,
        };
      if (error instanceof ConnectionError)
        return {
          status: error.status,
          messageId: error.code === "targetChanged" ? "accounts.targetChanged" : `connections.${error.code}`,
        };
      if (error instanceof CredentialError) return { status: 409, messageId: `connections.${error.code}` };
      if (error instanceof DocumentError) return { status: error.status, messageId: "connections.notFound" };
    },
    invalidBody: { messageId: "connections.invalidInput" },
    fallback: { status: 503, messageId: "accounts.authorizationUnavailable" },
    report: () => console.warn("[publication-accounts] Request could not be completed"),
  }),
};

export function accountRoutes(
  accounts: AwaitablePublicationStore<
    Pick<SocialAccountService<"sync">, "list" | "detail" | "create" | "update" | "disconnect">
  >,
  consent: AwaitablePublicationStore<OAuthConsent>,
  owner: (context: RouteContext) => string,
): Route[] {
  const id = (url: URL) => connectionId(url.searchParams.get("id"));
  const routes: OwnedRoute[] = [
    {
      path: "/api/publication-accounts",
      method: ["GET", "POST"],
      guards: [parseJson(8192, "POST")],
      handler: async (context, actor) => {
        if (context.req.method === "GET")
          return respondJson(context.res, 200, {
            accounts: await accounts.list(actor, connectionId(context.url.searchParams.get("project"))),
          });
        const input = accountInput(context.json!);
        callbackMatches(context, input.application.callbackUrl);
        respondJson(context.res, 201, { account: await accounts.create(actor, input) });
      },
    },
    {
      path: "/api/publication-accounts/detail",
      method: ["GET", "PUT"],
      guards: [parseJson(8192, "PUT")],
      handler: async (context, actor) => {
        if (context.req.method === "GET")
          return respondJson(context.res, 200, { account: await accounts.detail(actor, id(context.url)) });
        const input = accountUpdate(context.json!);
        if (input.application) callbackMatches(context, input.application.callbackUrl);
        respondJson(context.res, 200, { account: await accounts.update(actor, id(context.url), input) });
      },
    },
    {
      path: "/api/publication-accounts/authorize",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async (context, actor) => {
        const input = context.json!,
          current = await accounts.detail(actor, connectionId(input.id));
        if (current.version !== connectionVersion(input.version)) throw new ConnectionError("conflict", 409);
        callbackMatches(context, current.application.callbackUrl);
        respondJson(context.res, 201, { authorization: await consent.start(actor, current.id) });
      },
    },
    {
      path: "/api/publication-accounts/authorization",
      method: "GET",
      handler: async (context, actor) => {
        const authorization = await consent.status(actor, id(context.url));
        await accounts.detail(actor, authorization.connectionId);
        respondJson(context.res, 200, { authorization });
      },
    },
    {
      path: "/api/publication-accounts/verify",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async (context, actor) => {
        const input = context.json!;
        respondJson(context.res, 200, { authorization: await consent.verify(actor, connectionId(input.id)) });
      },
    },
    {
      path: "/api/publication-accounts/disconnect",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async (context, actor) => {
        const input = context.json!;
        respondJson(context.res, 200, {
          account: await accounts.disconnect(actor, connectionId(input.id), connectionVersion(input.version)),
        });
      },
    },
    {
      path: "/api/publication-accounts/x/complete",
      method: "POST",
      guards: [parseJson(8192)],
      handler: async (context, actor) => {
        const input = context.json!;
        if (
          Object.keys(input).some((key) => !["state", "code", "denied"].includes(key)) ||
          typeof input.state !== "string" ||
          typeof input.code !== "string" ||
          typeof input.denied !== "boolean"
        )
          throw new OAuthError("invalidOAuthInput");
        let attemptId: string | undefined;
        try {
          const state = input.state,
            authorization = await consent.stateStatus(actor, state);
          attemptId = authorization.id;
          callbackMatches(context, (await accounts.detail(actor, authorization.connectionId)).application.callbackUrl);
          if (input.denied) await consent.decline(actor, state);
          else await consent.callback(actor, state, input.code);
        } catch {
          /* The result page shows only durable state; raw provider errors never enter HTML or logs. */
        }
        respondJson(context.res, 200, {
          redirect:
            "/api/publication-accounts/authorization-result" +
            (attemptId ? "?id=" + encodeURIComponent(attemptId) : ""),
        });
      },
    },
    {
      path: "/api/publication-accounts/authorization-result",
      method: "GET",
      handler: async (context, actor) => {
        try {
          const result = await consent.status(actor, id(context.url)),
            connection = await accounts.detail(actor, result.connectionId);
          sendConsentResult(context, { ...result, projectId: connection.projectId });
        } catch {
          sendConsentResult(context, { phase: "failed" });
        }
      },
    },
    {
      path: "/api/publication-accounts/verify-return",
      method: "POST",
      handler: async (context, actor) => {
        const bytes = await readRequestBytes(context.req, 1024);
        const attemptId = connectionId(new URLSearchParams(bytes.toString("utf8")).get("id"));
        try {
          await consent.verify(actor, attemptId);
        } catch {
          /* Read-only retries retain durable status for the result page. */
        }
        resultRedirect(context, attemptId);
      },
    },
  ];
  return withRouteOwner(routes, owner, accountPolicy);
}
