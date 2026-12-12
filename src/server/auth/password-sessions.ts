import type { IncomingMessage } from "node:http";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { config } from "../config.js";
import { matchesCookieMutationOrigin, matchesRequestOrigin } from "./origin.js";
import {
  createPasswordSession,
  isAuthorizedHttpRequest,
  passwordSessionToken,
  safeEqual,
  verifyPasswordSession,
  verifyStoredPassword,
} from "./security.js";
import type { SessionRevocations } from "./session-ports.js";
import { createSessionRevocations } from "./session-revocations.js";
import type { AuthState } from "./state.js";
import type { LocalIdentity } from "./users/contracts.js";
import { recordLocalIdentity } from "./users/identity.js";
import { localAdministratorIdentity, type LocalAccounts } from "./users/service.js";

export function trustedPasswordRequest(req: IncomingMessage) {
  return matchesRequestOrigin({
    hostHeader: req.headers.host,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
  });
}

type BrowserSessionAccounts = Pick<
  LocalAccounts,
  "administratorPasswordSnapshot" | "administratorLogin" | "authenticate" | "login" | "watch"
>;

type SessionWatch = { token: string; member?: LocalIdentity };

export function createBrowserPasswordSessions(
  authState: AuthState,
  accounts?: BrowserSessionAccounts | null,
  revocations: SessionRevocations = createSessionRevocations(
    authState.revocationsPath,
    Date.now,
    authState.legacyRevocationsPath,
  ),
  guard?: () => import("./protection/service.js").LoginProtection | undefined,
) {
  let credentialRevision = -1;
  async function refresh() {
    await authState.refreshAdministrator();
    const snapshot = await accounts?.administratorPasswordSnapshot();
    if (!snapshot || snapshot.revision <= credentialRevision || !authState.administrator) return;
    credentialRevision = snapshot.revision;
    if (snapshot.password) authState.adoptAdministrator({ ...authState.administrator, password: snapshot.password });
  }

  const rootSessions = watchRootSessions(authState, refresh);
  const authenticatedCookies = new WeakMap<IncomingMessage, SessionWatch | null>();
  let closed = false;

  function explicitCredential(req: IncomingMessage) {
    return Boolean(
      req.headers.authorization &&
      [authState.secret, config.accessToken, authState.administrator ? null : config.environmentPassword].some(
        (secret) => secret && isAuthorizedHttpRequest(req, secret, false, false),
      ),
    );
  }

  async function isAuthorized(req: IncomingMessage) {
    recordLocalIdentity(req, null);
    authenticatedCookies.set(req, null);
    await refresh();
    if (closed) return false;
    // An unrelated Authorization header must never change cookie revocation semantics.
    if (explicitCredential(req)) {
      recordLocalIdentity(req, localAdministratorIdentity(authState));
      return true;
    }
    const token = passwordSessionToken(req);
    if (token && (!trustedPasswordRequest(req) || !matchesCookieMutationOrigin(req))) return false;
    if (token && (await revocations.has(token))) return false;
    const user = await accounts?.authenticate(token);
    if (closed) return false;
    if (user) {
      if (token && guard?.() && !(await guard()!.check(user.id, token, req))) return false;
      recordLocalIdentity(req, user);
      if (token) authenticatedCookies.set(req, { token, member: user });
      return true;
    }
    const secret = authState.secret;
    const authorized = isAuthorizedHttpRequest(req, secret, config.authMode === "none");
    if (authorized) {
      if (token && authState.administrator && guard?.() && !(await guard()!.check("installation", token, req)))
        return false;
      recordLocalIdentity(req, localAdministratorIdentity(authState));
      if (token && secret) authenticatedCookies.set(req, { token });
    }
    return authorized;
  }

  function rootToken() {
    if (!authState.secret) throw new Error("Authentication is not configured");
    return createPasswordSession(authState.secret).token;
  }

  async function login(username: string, password: string) {
    if (password.length === 0 || password.length > 256) return null;
    await refresh();
    const secret = authState.secret;
    const verification = verifyRootPassword(authState, accounts, username, password);
    const valid = typeof verification === "boolean" ? verification : await verification;
    if (valid && typeof verification !== "boolean") await refresh();
    if (valid && secret === authState.secret) return { token: rootToken(), root: true, user: "installation" };
    const session = accounts && username ? await accounts.login(username, password) : null;
    return session ? { token: session.token, root: false, user: session.identity.id } : null;
  }

  async function watchCredential({ token, member }: SessionWatch, close: () => void) {
    if (member && accounts) return accounts.watch(member, close);
    await refresh();
    return !closed && verifyPasswordSession(token, authState.secret) ? rootSessions.watch(close) : null;
  }

  return {
    refresh,
    isAuthorized,
    login,
    async signOut(req: IncomingMessage) {
      const token = passwordSessionToken(req);
      if (token) await revocations.revoke(token);
    },
    async watch(req: IncomingMessage, onRevoke: () => void) {
      // Some transports register a watch using a separate request carrying the same cookie.
      if (!authenticatedCookies.has(req) && passwordSessionToken(req) && !(await isAuthorized(req))) {
        onRevoke();
        return () => {};
      }
      const active = authenticatedCookies.get(req),
        protection = guard?.();
      const dispose = await attachSessionWatch(
        authenticatedCookies.get(req) ?? undefined,
        onRevoke,
        revocations,
        watchCredential,
        () => closed,
      );
      if (!active || !protection) return dispose;
      let running = false;
      const timer = setInterval(async () => {
        if (running) return;
        running = true;
        try {
          if (!(await protection.check(active.member?.id ?? "installation", active.token))) onRevoke();
        } catch {
          onRevoke();
        } finally {
          running = false;
        }
      }, 3000);
      timer.unref();
      return () => {
        clearInterval(timer);
        dispose();
      };
    },
    async close() {
      closed = true;
      rootSessions.close();
      await revocations.close();
    },
  };
}

async function attachSessionWatch(
  session: SessionWatch | undefined,
  onRevoke: () => void,
  revocations: SessionRevocations,
  watchCredential: (session: SessionWatch, close: () => void) => Promise<(() => void) | null>,
  closing: () => boolean,
): Promise<() => void> {
  const noop = () => {};
  if (closing()) {
    onRevoke();
    return noop;
  }
  if (!session) return noop;
  let revoked = false;
  function closeOnce() {
    if (revoked) return;
    revoked = true;
    onRevoke();
  }
  const unwatchSession = await revocations.watch(session.token, closeOnce);
  let unwatchCredential: (() => void) | null = null;
  try {
    if (!revoked && !closing()) unwatchCredential = await watchCredential(session, closeOnce);
  } catch (error) {
    unwatchSession();
    throw error;
  }
  if (revoked || closing() || !unwatchCredential) {
    unwatchSession();
    unwatchCredential?.();
    closeOnce();
    return noop;
  }
  return () => {
    unwatchSession();
    unwatchCredential();
  };
}

function verifyRootPassword(
  authState: AuthState,
  accounts: Pick<BrowserSessionAccounts, "administratorLogin"> | null | undefined,
  username: string,
  password: string,
) {
  const administrator = authState.administrator;
  if (administrator) {
    const passwordMatches = verifyStoredPassword(password, administrator.password);
    if (safeEqual(username, administrator.username)) return passwordMatches;
    return accounts ? accounts.administratorLogin(username).then((allowed) => allowed && passwordMatches) : false;
  }
  const legacyPassword = config.environmentPassword || config.accessToken;
  if (legacyPassword) return safeEqual(password, legacyPassword);
  return Boolean(authState.managedPassword && verifyStoredPassword(password, authState.managedPassword));
}

function watchRootSessions(authState: AuthState, refresh: () => Promise<void>) {
  const watchers = new Map<() => void, string | null>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling = false;

  function stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  function revoke(close: () => void) {
    watchers.delete(close);
    try {
      close();
    } catch (error) {
      reportDiagnostic("local-auth.root-session-close", error);
    }
  }

  function poll() {
    if (polling) return;
    polling = true;
    void refresh()
      .then(
        () => {
          for (const [close, secret] of [...watchers]) if (secret !== authState.secret) revoke(close);
        },
        () => {
          for (const close of [...watchers.keys()]) revoke(close);
        },
      )
      .finally(() => {
        polling = false;
        if (!watchers.size) stop();
      });
  }

  return {
    watch(close: () => void) {
      watchers.set(close, authState.secret);
      if (!timer) {
        timer = setInterval(poll, 1000);
        timer.unref();
      }
      return () => {
        watchers.delete(close);
        if (!watchers.size) stop();
      };
    },
    close() {
      stop();
      watchers.clear();
    },
  };
}
