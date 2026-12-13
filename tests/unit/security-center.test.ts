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

test("Usage is attributed once to a Bot and a task, with gateway activity kept separate", async () => {
  const db = new SQLiteHarnessMetadata(":memory:");
  try {
    const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
    const ledger = new SpendingLedger(db),
      gate = new Admission(new SecurityPolicy(db), ledger);
    const rule = { scope: "bot", id: "a", period: "day", metric: "calls", limit: 1, enforce: true, email: false };
    await ledger.change({ action: "budget", rule }, 0, "installation", "en");
    const send = () =>
      gate.within({ owner: "owner", botId: "a" }, () =>
        gate.run(
          { owner: "owner", runtimeId: "r" },
          undefined,
          async () => {
            await gate.run({ owner: "owner", runtimeId: "r" }, undefined, async () => 1, { channel: "gateway" });
            return 42;
          },
          { actual: { tokens: 81 } },
        ),
      );
    expect(await send()).toBe(42);
    await expect(send()).rejects.toMatchObject({ status: 403 });
    await gate.run({ owner: "owner", botId: "b" }, undefined, async () => true);
    const v = await ledger.overview();
    expect(v.days.at(-1)).toMatchObject({ tokens: 81, calls: 2, gateway: 1, blocked: 1, unknown: 1 });
    expect(v.rules[0]).toMatchObject({ used: 1, held: 0 });
    expect(v.recent.filter((e) => e.botId === "a")).toHaveLength(3);
    await expect(ledger.change({ action: "removeBudget", index: 0 }, 0, "operator", "en")).rejects.toMatchObject({
      status: 409,
    });
  } finally {
    db.close();
  }
});
test("A fixed cost ceiling serializes concurrent holds, survives restart and settles in the original month", async () => {
  const root = await mkdtemp(join(tmpdir(), "spend-"));
  const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
  let now = Date.UTC(2026, 0, 31, 23, 59);
  const path = join(root, "db");
  let db = new SQLiteHarnessMetadata(path);
  const open = () => new SpendingLedger(db, () => now);
  const unit = 1000000;
  const rule = {
    scope: "account",
    id: "cloud",
    period: "month",
    metric: "cost",
    currency: "CNY",
    limit: 100 * unit,
    enforce: true,
    email: true,
  };
  const begin = (n: number) =>
    open().begin({ owner: "owner" }, ["cloud"], "media", { currency: "CNY", cost: n * unit });
  try {
    await open().change({ action: "budget", rule }, 0, "operator", "en");
    await open().finish(await begin(82), "done", { currency: "CNY", cost: 82 * unit });
    const inFlight = await begin(12);
    const outcomes = await Promise.allSettled([begin(4), begin(4)]);
    const winners = outcomes.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    expect(winners).toHaveLength(1);
    const id = winners[0]!;
    await open().finish(id, "uncertain");
    db.close();
    db = new SQLiteHarnessMetadata(path);
    expect((await open().overview()).rules[0]).toMatchObject({ used: 82 * unit, held: 16 * unit });
    expect(await open().finish(id, "done", { currency: "CNY", cost: 2500000 })).toBe(true);
    expect(await open().finish(id, "done", { currency: "CNY", cost: 2500000 })).toBe(false);
    expect((await open().overview()).rules[0]).toMatchObject({ used: 84500000, held: 12 * unit });
    await expect(begin(4)).rejects.toMatchObject({ status: 403 });
    now += 120000;
    expect((await open().overview()).rules[0]).toMatchObject({ used: 0, held: 0 });
    expect((await open().overview()).unresolved[0]?.id).toBe(inFlight);
    await open().finish(inFlight, "done", { currency: "CNY", cost: 10 * unit });
    expect((await open().overview()).rules[0]?.used).toBe(0);
    await expect(open().begin({ owner: "owner" }, ["cloud"], "media")).rejects.toMatchObject({ status: 403 });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("Alert claims, observation thresholds, failure breaker and outstanding reservations", async () => {
  const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
  const { maintain } = await import("../../src/server/security/spending/maintenance.js");
  const db = new SQLiteHarnessMetadata(":memory:");
  let now = Date.UTC(2026, 5, 1);
  const l = new SpendingLedger(db, () => now);
  const begin = () => l.begin({ owner: "u", projectId: "p" }, [], "task");
  const rule = {
    scope: "project",
    id: "p",
    period: "minute",
    metric: "failures",
    limit: 2,
    enforce: true,
    email: true,
  };
  try {
    await l.change({ action: "budget", rule }, 0, "operator", "zh-CN");
    await l.change(
      { action: "budget", rule: { ...rule, metric: "tokens", limit: 10, email: false, enforce: false } },
      1,
      "operator",
      "zh-CN",
    );
    await l.finish(await begin(), "failed", { tokens: 8 });
    await l.finish(await begin(), "failed", { tokens: 4 });
    await expect(begin()).rejects.toMatchObject({ status: 403 });
    const delivered: string[] = [];
    const send = async (id: string) => {
      delivered.push(id);
    };
    await Promise.all([maintain(db, now, send), maintain(db, now, send)]);
    await maintain(db, now, send);
    expect(new Set(delivered).size).toBe(2);
    expect(delivered).toHaveLength(2);
    expect((await l.overview()).rules[1]?.used).toBe(12);
    now += 60000;
    await l.change({ action: "budget", rule: { ...rule, metric: "parallel", limit: 1 } }, 2, "operator", "en");
    const id = await begin();
    await l.finish(id, "uncertain");
    await expect(begin()).rejects.toMatchObject({ status: 403 });
    await l.change({ action: "reconcile", id, outcome: "done", tokens: 1 }, 3, "operator", "en");
    expect(await l.finish(id, "done")).toBe(false);
    await l.finish(await begin(), "done");
  } finally {
    db.close();
  }
});

test("Only a proven unsent call can release a reservation without a receipt", async () => {
  const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
  const { HarnessPromptError } = await import("../../src/shared/harness/contracts.js");
  const db = new SQLiteHarnessMetadata(":memory:");
  try {
    const ledger = new SpendingLedger(db),
      gate = new Admission(new SecurityPolicy(db), ledger);
    const rule = {
      scope: "global",
      id: "all",
      period: "day",
      metric: "cost",
      currency: "CNY",
      enforce: true,
      limit: 10,
      email: false,
    };
    await ledger.change({ action: "budget", rule }, 0, "operator", "en");
    const target = { owner: "u" },
      bounds = { cost: 10, currency: "CNY" };
    const denied = new HarnessPromptError("timeout", false);
    await expect(
      gate.run(
        target,
        undefined,
        async () => {
          throw denied;
        },
        { bounds },
      ),
    ).rejects.toBe(denied);
    expect((await ledger.overview()).rules[0]).toMatchObject({ held: 0, used: 0, unknown: 0 });
    const timeout = new DOMException("timeout", "TimeoutError");
    await expect(
      gate.run(
        target,
        undefined,
        async () => {
          throw timeout;
        },
        { bounds },
      ),
    ).rejects.toBe(timeout);
    const id = (await ledger.overview()).unresolved[0]!.id;
    expect(await ledger.finish(id, "unsent")).toBe(false);
    await expect(ledger.begin(target, [], "task", bounds)).rejects.toMatchObject({ status: 403 });
    await ledger.finish(id, "done");
    expect((await ledger.overview()).rules[0]).toMatchObject({ held: 10, used: 0 });
    await expect(
      ledger.change({ action: "reconcile", id, outcome: "done", cost: 1, currency: "USD" }, 1, "operator", "en"),
    ).rejects.toMatchObject({ status: 400 });
    await ledger.change({ action: "reconcile", id, outcome: "done", cost: 4, currency: "CNY" }, 1, "operator", "en");
    expect(await ledger.finish(id, "done", bounds)).toBe(false);
    expect((await ledger.overview()).rules[0]).toMatchObject({ held: 0, used: 4, unknown: 0 });
  } finally {
    db.close();
  }
});

test("Measured overruns trip only the enforced budget, once per window", async () => {
  const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
  const db = new SQLiteHarnessMetadata(":memory:");
  let now = Date.UTC(2026, 1, 1);
  try {
    const ledger = new SpendingLedger(db, () => now);
    const rule = { scope: "user", id: "u", period: "minute", metric: "tokens", enforce: true, limit: 100, email: true };
    await ledger.change({ action: "budget", rule }, 0, "operator", "en");
    const begin = (owner = "u") => ledger.begin({ owner }, [], "task", { tokens: 5 });
    const a = await begin(),
      b = await begin();
    await ledger.finish(a, "done", { tokens: 6 });
    await ledger.finish(b, "done", { tokens: 7 });
    await expect(begin()).rejects.toMatchObject({ status: 403 });
    const overview = await ledger.overview();
    expect(overview.rules[0]).toMatchObject({ used: 13, held: 0, overrun: true });
    expect(overview.alerts).toHaveLength(1);
    expect(overview.alerts[0]).toMatchObject({ overrun: true, delivery: "pending" });
    await ledger.finish(await begin("other"), "done", { tokens: 7 });
    now += 60000;
    await ledger.finish(await begin(), "done", { tokens: 4 });
    expect((await ledger.overview()).rules[0]?.used).toBe(4);
  } finally {
    db.close();
  }
});
