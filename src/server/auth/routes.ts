import { fresh, handleSecurity } from "./protection/http.js";
import { nonce } from "./protection/factors.js";
import { deviceCookie, type LoginProtection } from "./protection/service.js";
import type { Attempt } from "./protection/attempts.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { TLSSocket } from "node:tls";
import { respondJson } from "../http/respond.js";
import { createRouter, parseJson, type Route, type RouteContext } from "../http/router.js";
import { errorPayload } from "../i18n/error-payload.js";
import { createAdministratorSetup } from "./administrator-setup.js";
import { normalizeAdministratorUsername } from "./administrator-store.js";
import type { PasswordAuth } from "./contracts.js";
import { createBrowserPasswordSessions, trustedPasswordRequest } from "./password-sessions.js";
import { passwordSessionToken, isAuthorizedHttpRequest, passwordSessionCookie } from "./security.js";
import type { SessionRevocations } from "./session-ports.js";
import type { AuthState } from "./state.js";
import { localRequestIdentity } from "./users/identity.js";
import type { LocalAccounts } from "./users/service.js";

function sendAuthError(res: ServerResponse, status: number, error: string, headers: Record<string, string> = {}) {
  respondJson(res, status, errorPayload(error), headers);
}

function secureCookie(req: IncomingMessage) {
  return Boolean((req.socket as TLSSocket).encrypted) || req.headers.origin?.startsWith("https://") === true;
}

function installationCodeRequired(req: IncomingMessage) {
  return !isAuthorizedHttpRequest(req, null, true);
}

function loginThrottle() {
  const attempts = new Map<string, { count: number; expiresAt: number }>();
  const address = (req: IncomingMessage) => req.socket.remoteAddress || "unknown";

  return {
    clear(req: IncomingMessage) {
      attempts.delete(address(req));
    },
    limited(req: IncomingMessage) {
      const key = address(req);
      const now = Date.now();
      let entry = attempts.get(key);
      if (!entry || entry.expiresAt <= now) {
        for (const [candidate, value] of attempts) if (value.expiresAt <= now) attempts.delete(candidate);
        if (attempts.size >= 1024) attempts.delete(attempts.keys().next().value!);
        entry = { count: 0, expiresAt: now + 300_000 };
        attempts.set(key, entry);
      }
      return ++entry.count > 20;
    },
  };
}

const readCredentials = parseJson(16384);

function usernameAndPassword(json: Record<string, unknown> | undefined) {
  return {
    username: normalizeAdministratorUsername(json?.username),
    password: typeof json?.password === "string" ? json.password : "",
  };
}

/** Local administrator installation, legacy migration and browser sessions. */
export function createPasswordAuth({
  authState,
  revocations,
  accounts,
}: {
  authState: AuthState;
  revocations?: SessionRevocations;
  accounts?: LocalAccounts | null;
}): PasswordAuth {
  let protection: LoginProtection | undefined;
  const attempts = new WeakMap<IncomingMessage, Attempt>();
  const throttle = loginThrottle();
  const sessions = createBrowserPasswordSessions(authState, accounts, revocations, () => protection);
  const setup = createAdministratorSetup(authState, sessions.refresh);

  function respondSession(ctx: RouteContext, token: string, migrationRequired: boolean) {
    throttle.clear(ctx.req);
    respondJson(
      ctx.res,
      200,
      { ok: true, migrationRequired },
      {
        "set-cookie": passwordSessionCookie(token, { secure: secureCookie(ctx.req) }),
      },
    );
  }

  function credentials(handler: Route["handler"]): Route["handler"] {
    return async (ctx) => {
      if (!trustedPasswordRequest(ctx.req)) return sendAuthError(ctx.res, 403, "auth.requestRejected");
      if (!protection && throttle.limited(ctx.req))
        return sendAuthError(ctx.res, 429, "auth.tooManyAttempts", { "retry-after": "300" });
      try {
        await readCredentials(ctx);
      } catch {
        return sendAuthError(ctx.res, 400, "auth.invalidRequest");
      }
      if (protection) {
        const { username } = usernameAndPassword(ctx.json);
        const attempt = await protection.attempt(
          ctx.req,
          username,
          ctx.url.pathname === "/api/auth/setup" ? "setup" : "login",
        );
        if (!attempt) return sendAuthError(ctx.res, 429, "auth.tooManyAttempts", { "retry-after": "300" });
        attempts.set(ctx.req, attempt);
      }
      return handler(ctx);
    };
  }

  const routes = [
    {
      path: "/api/auth/status",
      method: "GET",
      async handler({ req, res }) {
        if (protection && !deviceCookie(req))
          res.setHeader(
            "Set-Cookie",
            "pf_device=" +
              nonce() +
              "; HttpOnly; SameSite=Strict; Path=/; Max-Age=15552000" +
              (secureCookie(req) ? "; Secure" : ""),
          );
        const authenticated = await sessions.isAuthorized(req);
        const identity = authenticated ? localRequestIdentity(req) : null;
        respondJson(res, 200, {
          authMode: "local",
          authenticated,
          setupRequired: setup.required(),
          migrationRequired: setup.migrationRequired(),
          usernameRequired: Boolean(authState.administrator),
          installationCodeRequired: setup.required() && installationCodeRequired(req),
          passwordRequired: authState.browserPasswordConfigured(),
          passwordResetAvailable: accounts ? await accounts.passwordResetAvailable() : false,
          ...(identity ? { identity: { id: identity.id, username: identity.username, role: identity.role } } : {}),
        });
      },
    },
    {
      path: "/api/auth/setup",
      method: "POST",
      handler: credentials(async (ctx) => {
        const result = await setup.install(
          { ...usernameAndPassword(ctx.json), installationCode: ctx.json?.installationCode },
          () => installationCodeRequired(ctx.req),
          () => sessions.isAuthorized(ctx.req),
        );
        if ("status" in result) return sendAuthError(ctx.res, result.status, result.messageId);
        if (protection) {
          const resultAuth = await protection.login(ctx.req, "installation", result.token, {}, attempts.get(ctx.req)!);
          if (resultAuth.status !== 200) return respondJson(ctx.res, resultAuth.status, resultAuth.data);
        }
        respondSession(ctx, result.token, setup.migrationRequired());
      }),
    },
    {
      path: "/api/auth/login",
      method: "POST",
      handler: credentials(async (ctx) => {
        const { username, password } = usernameAndPassword(ctx.json);
        const session = await sessions.login(username, password);
        const attempt = attempts.get(ctx.req);
        if (!session && protection && attempt?.count === 5) {
          const id = await accounts?.loginId(username);
          if (id) await protection.failed(ctx.req, id);
        }
        if (!session)
          return sendAuthError(
            ctx.res,
            401,
            authState.administrator ? "auth.incorrectCredentials" : "auth.incorrectPassword",
          );
        if (protection && attempt && authState.administrator) {
          const result = await protection.login(ctx.req, session.user, session.token, ctx.json!, attempt);
          if (result.status !== 200) return respondJson(ctx.res, result.status, result.data);
        }
        respondSession(ctx, session.token, session.root && setup.migrationRequired());
      }),
    },
    {
      path: "/api/auth/logout",
      method: "POST",
      async handler(ctx) {
        if (!trustedPasswordRequest(ctx.req)) return sendAuthError(ctx.res, 403, "auth.requestRejected");
        if (!(await sessions.isAuthorized(ctx.req))) return sendAuthError(ctx.res, 401, "auth.authenticationRequired");
        await readCredentials(ctx);
        await sessions.signOut(ctx.req);
        const user = localRequestIdentity(ctx.req),
          token = passwordSessionToken(ctx.req);
        if (user && token) await protection?.logout(ctx.req, user.id, token);
        respondJson(
          ctx.res,
          200,
          { ok: true },
          {
            "set-cookie": passwordSessionCookie("", { secure: secureCookie(ctx.req), maxAgeSeconds: 0 }),
          },
        );
      },
    },
  ] satisfies Route[];
  const knownPaths = new Set(routes.map(({ path }) => path));
  const dispatch = createRouter(routes);

  return {
    protect(value) {
      protection = value;
    },
    fresh: (req, conversation) => fresh(protection, req, conversation),
    handleSecurity: (req, res, url) => handleSecurity(protection, req, res, url, sessions.login),
    async handle(req, res, url) {
      if (!knownPaths.has(url.pathname)) return false;
      await sessions.refresh();
      return dispatch({ req, res, url });
    },
    watch: sessions.watch,
    close: sessions.close,
    isAuthorized: sessions.isAuthorized,
    passwordSetupRequired: setup.required,
    installationCode: setup.installationCode,
  };
}
