import { test, expect } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlHarnessModule } from "../../src/server/database/modules/harness.js";
import { MySQLHarnessMetadata } from "../../src/server/harness/storage/mysql.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { CredentialCipher } from "../../src/server/security/crypto/cipher.js";
import { LoginProtection } from "../../src/server/auth/protection/service.js";
import { SecurityPolicy } from "../../src/server/security/control/policy.js";
import { resetInstallation, profileKey } from "../../src/server/auth/protection/state.js";
import { regionLookup } from "../../src/server/auth/protection/alerts.js";
import { timeCode, base32 } from "../../src/server/auth/protection/factors.js";
import { reserveAttempt } from "../../src/server/auth/protection/attempts.js";
import { conversationOperation, requestsFullAccess } from "../../src/shared/privileged-rpc.js";
import type { RecordStore } from "../../src/server/storage-records/contracts.js";

test("TOTP matches the six-digit RFC 6238 SHA-1 vector and full access has parity across transports", () => {
  expect(timeCode(Buffer.from("12345678901234567890"), 1)).toBe("287082");
  expect(base32(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
  expect(requestsFullAccess({ sandbox: "danger-full-access" })).toBe(true);
  expect(requestsFullAccess({ sandboxPolicy: { type: "dangerFullAccess" } })).toBe(true);
  expect(requestsFullAccess({ sandbox: "workspace-write" })).toBe(false);
});
const owner = "installation";
function request(address: string) {
  return {
    headers: { "user-agent": "test", origin: "https://example.test" },
    socket: { remoteAddress: address },
  } as IncomingMessage;
}
async function sharedLimits(store: RecordStore, other: RecordStore) {
  const n = Date.now();
  for (const dimension of ["device", "ip", "user"]) {
    const results = await Promise.all(
      Array.from({ length: 22 }, (_, i) =>
        reserveAttempt(
          i % 2 ? store : other,
          dimension === "user" ? "fixed" : dimension + i,
          dimension === "ip" ? "fixed" : dimension + i,
          dimension === "device" ? "fixed" : dimension + i,
          n,
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(20);
  }
  expect(await reserveAttempt(store, "fixed", "fixed", "fixed", n + 300001)).toBeTruthy();
  expect(JSON.stringify(await store.list("auth-attempt"))).not.toContain("fixed");
}
function secretBytes(text: string) {
  const bits = Array.from(text, (x) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(x).toString(2).padStart(5, "0")).join(
    "",
  );
  return Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
}
async function lifecycle(store: RecordStore, other: RecordStore) {
  let now = Date.now();
  const key = randomBytes(32),
    events: string[] = [];
  const options = {
    now: () => now,
    cipher: new CredentialCipher({ load: async () => ({ id: "test", bytes: Buffer.from(key) }) }),
    initialize: async () => {},
    region: regionLookup("west,192.0.2.0/24;east,198.51.100.0/24"),
    address: (req: IncomingMessage) => req.socket.remoteAddress!,
    alert: async (_id: string, reason: string) => {
      events.push(reason);
    },
  };
  const a = new LoginProtection({ ...options, store }),
    b = new LoginProtection({ ...options, store: other });
  const r = request("192.0.2.2"),
    east = request("198.51.100.3");
  const token = (id: string) => String(now + 604800000) + "." + id;
  const first = token("first"),
    second = token("second"),
    third = token("third");
  const login = async (req: IncomingMessage, t: string, proof?: string) =>
    a.login(req, owner, t, { proof }, (await a.attempt(req, "root"))!);
  r.headers.cookie = "pf_device=" + "a".repeat(43);
  await login(r, first);
  await login(east, second);
  expect(events).toContain("region");
  const id = (await a.summary(owner, first)).devices.find((x) => !x.current)!.id;
  const manage = (body: Record<string, unknown>) => b.manage(r, owner, first, body, async () => true);
  expect((await manage({ action: "revoke", id })).status).toBe(200);
  expect(await a.check(owner, second, r)).toBe(false);
  const { secret, codes, enrollment } = (await manage({ action: "prepare", method: "totp" })).data as {
    secret: string;
    enrollment: string;
    codes: string[];
  };
  const db = (await store.read(profileKey(owner)))!.data;
  for (const value of [first, secret, ...codes]) expect(db).not.toContain(value);
  const proof = timeCode(secretBytes(secret), Math.floor(now / 30000));
  expect((await manage({ action: "finish", proof, enrollment: "expired" })).status).toBe(403);
  expect((await manage({ action: "finish", proof, enrollment })).status).toBe(200);
  expect((await login(r, third)).status).toBe(428);
  expect((await login(r, third, proof)).status).toBe(403);
  now += 301000;
  expect(await b.recent(owner, first)).toBe(false);
  expect(await b.recent(owner, first, r)).toBe(true);
  const mobile = request("192.0.2.77");
  mobile.headers.cookie = r.headers.cookie;
  expect(await b.recent(owner, first, mobile)).toBe(true);
  mobile.headers["user-agent"] = "other";
  expect(await b.recent(owner, first, mobile)).toBe(false);
  expect(await b.recent(owner, first, request("192.0.2.2"))).toBe(false);
  east.headers.cookie = r.headers.cookie;
  expect(await b.recent(owner, first, east)).toBe(false);
  expect(await b.verificationReason(owner, first, r)).toBeNull();
  expect(await b.verificationReason(owner, first)).toBe("sensitive");
  expect(await b.verificationReason(owner, first, mobile)).toBe("browser");
  expect(await b.verificationReason(owner, first, east)).toBe("region");
  expect(await b.verificationReason(owner, first, request("192.0.2.2"))).toBe("missing");
  const changed = request("192.0.2.2");
  changed.headers.cookie = "pf_device=" + "b".repeat(43);
  expect(await b.verificationReason(owner, first, changed)).toBe("device");
  const migrated = token("migrated");
  expect(await b.verificationReason(owner, migrated, r)).toBe("legacy");
  expect(await b.recent(owner, second, east)).toBe(false);
  expect(await b.recent("other", first, r)).toBe(false);
  expect(
    await b.recent(owner, first, {
      ...r,
      headers: { ...r.headers, cookie: "pf_device=" + "b".repeat(43) },
    } as IncomingMessage),
  ).toBe(false);
  for (const method of ["thread/start", "thread/resume", "thread/fork", "turn/start", "turn/steer"])
    expect(conversationOperation(method)).toBe(true);
  expect(conversationOperation("config/write")).toBe(false);
  expect((await manage({ action: "disable" })).status).toBe(428);
  expect(
    (await manage({ action: "verify", proof: timeCode(secretBytes(secret), Math.floor(now / 30000)) })).status,
  ).toBe(200);
  const results = await Promise.all([login(r, third, codes[0]), login(r, second, codes[0])]);
  expect(results.map((x) => x.status).sort()).toEqual([200, 403]);
  expect(await b.check(owner, first, r)).toBe(false);
  expect(await b.recent(owner, first, r)).toBe(false);
  expect(events).toContain("recovery");
  const policy = new SecurityPolicy(store);
  const receipt = await policy.change(0, { action: "issue" }, { session: "local", actor: owner, address: "" });
  await expect(policy.offlineRecovery("invalid", resetInstallation)).rejects.toMatchObject({ status: 403 });
  expect((await b.summary(owner, first)).totp).toBe(true);
  await policy.offlineRecovery(receipt.recoveryCode!, resetInstallation);
  expect((await b.summary(owner, first)).totp).toBe(false);
  expect(await b.check(owner, third, r)).toBe(false);
  expect((await policy.snapshot()).access.maintenance).toBe(true);
  await expect(policy.offlineRecovery(receipt.recoveryCode!, resetInstallation)).rejects.toMatchObject({ status: 403 });
}
for (const mysql of [false, true])
  test.skipIf(mysql && !process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
    "Shared login reservations, MFA, revocations and recovery on " + (mysql ? "MySQL" : "SQLite"),
    async () => {
      const root = await mkdtemp(join(tmpdir(), "login-storage-"));
      const db = mysql ? await isolatedMySQLDatabase("logins") : null;
      const open = () => (db ? new MySQLHarnessMetadata(db.sql) : new SQLiteHarnessMetadata(join(root, "auth.sqlite")));
      if (db) await new DatabaseRegistry().register(mysqlHarnessModule).upgrade(new MySQLSchemaConnection(db.sql));
      const store = open(),
        other = db ? open() : store;
      try {
        await sharedLimits(store, other);
        await lifecycle(store, other);
        const reopened = open();
        try {
          expect(await reopened.read(profileKey(owner))).toBeTruthy();
        } finally {
          await reopened.close();
        }
      } finally {
        await store.close();
        if (db) {
          await other.close();
          await db.close();
        }
        await rm(root, { recursive: true, force: true });
      }
    },
    20000,
  );

test("Only a verified administrator mailbox receives deduplicated device notices via local TLS SMTP", async () => {
  const { smtpFixture } = await import("../support/smtp-fixture.js");
  const { localAuthFixture } = await import("../support/local-auth-fixture.mjs");
  const mail = await smtpFixture();
  const f = await localAuthFixture();
  const login = { username: "example", password: "Fixture-pass-123" };
  try {
    const setup = await f.post("/api/auth/setup", login);
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const saved = await fetch(f.base + "/api/local-users/mail", {
      method: "PUT",
      headers: { origin: f.base, cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...mail.config, revision: 0, publicUrl: f.base }),
    });
    expect(saved.status).toBe(200);
    expect(
      (
        await f.post(
          "/api/local-users/email",
          { email: "owner@example.com", operationId: crypto.randomUUID() },
          { cookie },
        )
      ).status,
    ).toBe(202);
    for (let i = 0; i < 80 && !mail.messages.length; i++) await Bun.sleep(100);
    const link = new URL(mail.messages[0]!.html.match(/href="([^"]+)"/)![1]!);
    const token = new URLSearchParams(link.hash.slice(1)).get("token");
    expect((await f.post("/api/local-users/email/confirm", { token })).status).toBe(200);
    for (const agent of ["Test device A", "Test device B"])
      expect((await f.post("/api/auth/login", login, { "user-agent": agent })).status).toBe(200);
    for (let i = 0; i < 80 && mail.messages.length < 2; i++) await Bun.sleep(100);
    await Bun.sleep(200);
    expect(mail.messages).toHaveLength(2);
    expect(mail.messages[1]!.html).toContain("New device sign-in");
    expect(mail.messages[1]!.html).not.toContain(login.password);
    expect(mail.messages[1]!.html).not.toContain(cookie);
  } finally {
    await f.dispose();
    await mail.close();
  }
}, 25000);

test("Browser login never issues a cookie before proof; recovery survives a restart and signs out the previous device", async () => {
  const { localAuthFixture } = await import("../support/local-auth-fixture.mjs");
  const f = await localAuthFixture();
  const login = { username: "example", password: "Fixture-pass-123" };
  const path = "/api/personal/login-security";
  const cookie = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
  try {
    const first = cookie(await f.post("/api/auth/setup", login));
    const second = cookie(await f.post("/api/auth/login", login));
    const post = (body: object) => f.post(path, body, { cookie: first });
    const list = await (await fetch(f.base + path, { headers: { cookie: first } })).json();
    const id = list.devices.find((d: { current: boolean }) => !d.current).id;
    expect((await post({ action: "revoke", id })).status).toBe(200);
    const allowed = (token: string) => fetch(f.base + path, { headers: { cookie: token } }).then((r) => r.status);
    expect(await allowed(second)).toBe(401);
    const draft = await (await post({ action: "prepare", method: "totp" })).json();
    const proof = timeCode(secretBytes(draft.secret), Math.floor(Date.now() / 30000));
    expect((await post({ action: "finish", enrollment: draft.enrollment, proof })).status).toBe(200);
    await f.restart();
    const challenge = await f.post("/api/auth/login", login);
    expect(challenge.status).toBe(428);
    expect(challenge.headers.get("set-cookie")).toBeNull();
    expect((await f.post("/api/auth/login", { ...login, proof })).status).toBe(403);
    const recovered = await f.post("/api/auth/login", { ...login, proof: draft.codes[0] });
    expect(recovered.status).toBe(200);
    expect(await allowed(first)).toBe(401);
    expect(await allowed(cookie(recovered))).toBe(200);
    expect((await f.post("/api/auth/login", { ...login, proof: draft.codes[0] })).status).toBe(403);
  } finally {
    await f.dispose();
  }
}, 20000);
