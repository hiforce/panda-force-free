import { expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import { createStoredAdministrator } from "../../src/server/auth/administrator-store.js";
import { createBrowserPasswordSessions } from "../../src/server/auth/password-sessions.js";
import type { StoredPassword } from "../../src/server/auth/password-store.js";
import { createPasswordSession, passwordSessionCookie, verifyPasswordSession } from "../../src/server/auth/security.js";
import { createAuthState } from "../../src/server/auth/state.js";

function credentials() {
  const auth = createAuthState({ environmentPassword: null, accessToken: null, managedPasswordDisabled: true });
  auth.adoptAdministrator(createStoredAdministrator("owner", "Original123"));
  let stored: StoredPassword | undefined;
  let revision = 0;
  return {
    auth,
    accounts: {
      async administratorPasswordSnapshot() {
        return { revision, password: stored };
      },
      async authenticate() {
        return null;
      },
      async login() {
        return null;
      },
      async watch() {
        return () => {};
      },
      async administratorLogin() {
        return false;
      },
    },
    revocations: { has: () => false, revoke() {}, watch: () => () => {}, close() {} },
    rotate() {
      stored = createStoredAdministrator("owner", "Replacement456").password;
      revision++;
    },
  };
}

test("administrator login refreshes the stored password after waiting for alias confirmation", async () => {
  const { auth, accounts, revocations, rotate } = credentials();
  const checking = Promise.withResolvers<void>();
  const alias = Promise.withResolvers<boolean>();
  const sessions = createBrowserPasswordSessions(
    auth,
    {
      ...accounts,
      administratorLogin(username) {
        expect(username).toBe("owner@example.test");
        checking.resolve();
        return alias.promise;
      },
    },
    revocations,
  );

  try {
    const original = auth.secret;
    const pending = sessions.login("owner@example.test", "Original123");
    await checking.promise;
    rotate();
    expect(auth.secret).toBe(original);
    alias.resolve(true);
    expect(await pending).toBeNull();
    expect(auth.secret).not.toBe(original);

    const current = await sessions.login("owner", "Replacement456");
    expect(current?.root).toBe(true);
    expect(verifyPasswordSession(current?.token, auth.secret)).toBe(true);
  } finally {
    await sessions.close();
  }
});

function requestWithCookie(token: string) {
  return {
    headers: { cookie: passwordSessionCookie(token).split(";")[0], host: "127.0.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
    method: "GET",
  } as IncomingMessage;
}

test("rotation during browser watcher setup closes the old cookie and releases its revocation listener", async () => {
  const { auth, accounts, revocations, rotate } = credentials();
  const request = requestWithCookie(createPasswordSession(auth.secret).token);
  const registering = Promise.withResolvers<void>();
  const registered = Promise.withResolvers<() => void>();
  let released = 0;
  let closed = 0;
  const sessions = createBrowserPasswordSessions(auth, accounts, {
    ...revocations,
    watch() {
      registering.resolve();
      return registered.promise;
    },
  });

  try {
    expect(await sessions.isAuthorized(request)).toBe(true);
    const watching = sessions.watch(request, () => {
      closed++;
    });
    await registering.promise;
    rotate();
    registered.resolve(() => {
      released++;
    });
    const stop = await watching;
    expect(closed).toBe(1);
    expect(released).toBe(1);
    stop();
    expect(released).toBe(1);
  } finally {
    await sessions.close();
  }
});

test("revocation during registration closes once, including during password rotation and shutdown", async () => {
  const { auth, accounts, revocations, rotate } = credentials();
  const request = requestWithCookie(createPasswordSession(auth.secret).token);
  const registering = Promise.withResolvers<() => void>();
  const registered = Promise.withResolvers<() => void>();
  let released = 0;
  let closed = 0;
  const sessions = createBrowserPasswordSessions(auth, accounts, {
    ...revocations,
    watch(_token, notify) {
      registering.resolve(notify);
      return registered.promise;
    },
  });

  expect(await sessions.isAuthorized(request)).toBe(true);
  const watching = sessions.watch(request, () => {
    closed++;
  });
  const notify = await registering.promise;
  rotate();
  notify();
  await sessions.close();
  registered.resolve(() => {
    released++;
  });
  const stop = await watching;
  expect(closed).toBe(1);
  expect(released).toBe(1);
  stop();
  expect(released).toBe(1);
});

test("a late MySQL password snapshot cannot reactivate a superseded credential", async () => {
  const { auth, accounts, revocations } = credentials();
  const original = auth.secret;
  const before = auth.administrator!.password;
  const after = createStoredAdministrator("owner", "Replacement456").password;
  const firstStarted = Promise.withResolvers<void>();
  const firstResult = Promise.withResolvers<{ revision: number; password: StoredPassword }>();
  let reads = 0;
  const sessions = createBrowserPasswordSessions(
    auth,
    {
      ...accounts,
      async administratorPasswordSnapshot() {
        if (++reads !== 1) return { revision: 3, password: after };
        firstStarted.resolve();
        return firstResult.promise;
      },
    },
    revocations,
  );
  try {
    const stale = sessions.refresh();
    await firstStarted.promise;
    await sessions.refresh();
    const current = auth.secret;
    expect(current).not.toBe(original);
    firstResult.resolve({ revision: 2, password: before });
    await stale;
    expect(auth.secret).toBe(current);
  } finally {
    await sessions.close();
  }
});
