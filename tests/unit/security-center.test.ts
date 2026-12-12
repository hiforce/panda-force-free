import { operatorPolicy } from "../../src/server/application/security-operator.js";
import { ingressDeclarations } from "../../scripts/quality/ingress-contract.js";
import { test, expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { SecurityPolicy } from "../../src/server/security/control/policy.js";
import { Admission } from "../../src/server/security/control/admission.js";
import { clientAddressResolver, networkAllows } from "../../src/server/security/control/network.js";
import { accessRules, commandOf } from "../../src/server/security/control/validation.js";
import { ingressKind } from "../../src/server/auth/security-ingress.js";
const who = { actor: "owner", session: "alpha", address: "192.168.10.2" };
const access = accessRules({
  network: "allowlist",
  ranges: ["192.168.10.0/24", "2001:db8::/32"],
  maintenance: true,
  invitedOnly: true,
});
test("policy trials require a recovery key, the current network and a different verified session", async () => {
  let time = 1000;
  const db = new SQLiteHarnessMetadata(":memory:");
  try {
    const policy = new SecurityPolicy(db, () => time);
    const trial = { action: "trial", access } as const;
    await expect(policy.change(0, trial, who)).rejects.toMatchObject({ code: "recovery" });
    const issued = await policy.change(0, { action: "issue" }, who);
    if (!("recoveryCode" in issued) || !issued.recoveryCode) throw Error();
    const code = issued.recoveryCode;
    expect(JSON.stringify(await db.read("security:installation:v1"))).not.toContain(code);
    await expect(policy.change(1, trial, { ...who, address: "203.0.113.1" })).rejects.toMatchObject({ status: 409 });
    await policy.change(1, trial, who);
    await expect(policy.change(2, { action: "confirm" }, who)).rejects.toMatchObject({ status: 409 });
    time += 300000;
    expect((await policy.snapshot()).access.network).toBe("open");
    await policy.change(2, trial, who);
    await policy.change(3, { action: "confirm" }, { ...who, session: "beta" });
    expect((await policy.snapshot()).access.network).toBe("allowlist");
    await policy.offlineRecovery(code);
    await expect(policy.offlineRecovery(code)).rejects.toMatchObject({ status: 403 });
    expect(await policy.snapshot()).toMatchObject({
      recoveryReady: false,
      access: { maintenance: true, network: "open" },
      paused: [{ scope: "global", id: "all" }],
    });
  } finally {
    db.close();
  }
});
test("source trust, endpoint classes and strict commands", () => {
  const resolve = clientAddressResolver(["10.2.0.0/16"]);
  const req = (peer: string, hops?: string) =>
    ({ socket: { remoteAddress: peer }, headers: { "x-forwarded-for": hops } }) as IncomingMessage;
  expect(resolve(req("10.2.0.1", "172.16.0.1, 203.0.113.2, 10.2.2.3"))).toBe("203.0.113.2");
  expect(resolve(req("10.2.0.1"))).toBe("");
  expect(resolve(req("203.0.113.1", "192.168.10.1"))).toBe("");
  expect(networkAllows(access, resolve(req("::ffff:192.168.10.3")))).toBe(true);
  expect(networkAllows(access, "2001:db8::1")).toBe(true);
  expect(networkAllows(access, "2001:db9::1")).toBe(false);
  expect(() => commandOf({ action: "recover" })).toThrow();
  expect(() => accessRules({ ...access, ranges: ["0.0.0.0/0"] })).toThrow();
  expect(ingressKind("/api/auth/login-extra")).toBe("authenticated");
  expect(ingressKind("/api/cli/v1/session")).toBe("cli");
  expect(ingressKind("/api/v1/bots/sample/tasks")).toBe("bot");
});
test("each stop persists across reopen, fences new work and cancels only matching active calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "security-"));
  const path = join(root, "policy.sqlite");
  let db = new SQLiteHarnessMetadata(path);
  try {
    const policy = new SecurityPolicy(db);
    await policy.change(0, { action: "assign", account: "acct", source: "connector:one", limit: "alerts" }, who);
    const target = { owner: "alice", botId: "bot", runtimeId: "run", source: "connector:one" };
    const gate = new Admission(policy);
    for (const [scope, id] of [
      ["user", "alice"],
      ["bot", "bot"],
      ["runtime", "run"],
      ["account", "acct"],
      ["global", "all"],
    ] as const) {
      const { revision } = await policy.snapshot();
      const stop = { scope, id };
      await gate.run(target, undefined, async (signal) => {
        await policy.change(revision, { action: "pause", target: stop }, who);
        await gate.refresh();
        expect(signal.aborted).toBe(true);
        await expect(gate.assert(target)).rejects.toMatchObject({ code: "paused" });
        if (scope === "account")
          await expect(
            policy.change(
              revision + 1,
              { action: "assign", account: "other", source: "connector:one", limit: "unknown" },
              who,
            ),
          ).rejects.toMatchObject({ status: 409 });
      });
      if (scope !== "global") await gate.assert({ owner: "other" });
      await policy.change(revision + 1, { action: "resume", target: stop }, who);
      await gate.assert(target);
    }
    const { revision } = await policy.snapshot();
    const results = await Promise.allSettled(
      [1, 2].map(() => policy.change(revision, { action: "pause", target: { scope: "global", id: "all" } }, who)),
    );
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    db.close();
    db = new SQLiteHarnessMetadata(path);
    await expect(new Admission(new SecurityPolicy(db)).assert(target)).rejects.toMatchObject({ status: 403 });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("an operator can pause offline, recover once and leave the installation locked to admin login", async () => {
  const root = await mkdtemp(join(tmpdir(), "operator-"));
  try {
    const noInput = async () => {
      throw Error();
    };
    await expect(operatorPolicy(root, "status", noInput)).rejects.toThrow();
    await mkdir(join(root, "data"));
    const db = new SQLiteHarnessMetadata(join(root, "data", "harness.sqlite"));
    const issued = await new SecurityPolicy(db).change(0, { action: "issue" }, who);
    db.close();
    if (!("recoveryCode" in issued) || !issued.recoveryCode) throw Error();
    const code = issued.recoveryCode;
    expect(await operatorPolicy(root, "pause", noInput)).toMatchObject({ paused: true, maintenance: false });
    expect(await operatorPolicy(root, "recover", async () => code)).toMatchObject({
      paused: true,
      maintenance: true,
      recoveryReady: false,
    });
    await expect(operatorPolicy(root, "recover", async () => code)).rejects.toMatchObject({ status: 403 });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
test("new declarations and changes to method, path and listener require ingress review", () => {
  const read = (text: string) => ingressDeclarations("sample.ts", text);
  const get = 'const route={path: matcher,method:"GET",handler}';
  expect(read(get)).not.toEqual(read(get.replace("GET", "POST")));
  expect(read(get)).not.toEqual(read(get.replace("matcher", "newMatcher")));
  expect(read('http.createServer(handle);server.on("upgrade", upgrade);')).toHaveLength(2);
  expect(read('if(url.pathname==="/api/new")handle()')).toHaveLength(1);
});
