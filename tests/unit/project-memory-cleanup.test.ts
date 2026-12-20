import { test, expect } from "bun:test";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { ProjectMemoryEvidence } from "../../src/server/project-memory/evidence.js";
import { ProjectMemoryIndexes } from "../../src/server/project-memory/indexes.js";
import { MemoryPolicyStore } from "../../src/server/project-memory/policy-store.js";
import { MemoryConsolidation } from "../../src/server/project-memory/consolidation.js";
import { save } from "../../src/server/project-memory/storage/values.js";
import {
  namespace,
  policyKind,
  policyKey,
  evidenceKind,
  entryId,
  type MemoryEvidence,
} from "../../src/server/project-memory/records.js";
import type { ModelReviewPort } from "../../src/server/project-memory/model-review.js";

const owner = "alice",
  project = "example",
  bucket = namespace(owner, project);
async function fixture(changes: unknown[], duplicate = false, timeouts = 0) {
  const store = new SQLiteHarnessMetadata(":memory:");
  let generation = 1,
    now = 100,
    calls = 0,
    allowed = true;
  const evidence = new ProjectMemoryEvidence(
    store,
    async () => generation,
    async () => false,
  );
  const indexes = new ProjectMemoryIndexes(store, evidence, () => now);
  const policies = new MemoryPolicyStore(store, async () => {});
  const models: ModelReviewPort = {
    resolve: async (_, s) => s,
    review: async () => {
      throw Error();
    },
    consolidate: async (_, _s, _input, _signal, verify) => {
      if (verify) return { approved: [0] };
      calls++;
      if (calls <= timeouts) throw new DOMException("Test timeout", "TimeoutError");
      return { changes };
    },
  };
  const service = new MemoryConsolidation(
    store,
    evidence,
    policies,
    indexes,
    () => now,
    new AbortController().signal,
    models,
    async () => {
      if (!allowed) throw Error("denied");
    },
  );
  const put = async (i: number, value: string) =>
    store.transaction(async (tx) => {
      const key = "key-" + i;
      const row: MemoryEvidence = {
        key,
        id: key,
        value,
        title: duplicate ? "Same" : key,
        scope: "project",
        replaces: false,
        recordedAt: i + 1,
        conversationId: "session",
        messageId: key,
        generation: 1,
      };
      await save(tx, key, evidenceKind, bucket, row);
      await indexes.dirty(tx, owner, project, false, [entryId(key, row.scope)]);
    });
  await store.transaction((tx) =>
    save(tx, policyKey(owner, project), policyKind, bucket, {
      revision: 1,
      organization: true,
      write: true,
      model: { enabled: true, selection: { runtimeId: "test", model: "m", effort: "low" } },
    }),
  );
  for (let i = 0; i < 5; i++) await put(i, duplicate ? "same fact" : "fact " + i);
  const view = () => service.view(owner, project);
  const send = async (action: string, opts = {}) =>
    service.command(owner, project, { action, revision: (await view()).revision, ...opts });
  const page = () => indexes.topics.page(owner, project, "", "", 0);
  const scan = async () => {
    await send("scan");
    await service.close();
    return (await view()).pending!;
  };
  return {
    store,
    service,
    evidence,
    put,
    page,
    send,
    view,
    scan,
    deny: () => {
      allowed = false;
    },
    revoke: () => generation++,
    advance: () => (now += 1900000),
    calls: () => calls,
  };
}
const merge = { kind: "merge", ids: [0, 1], value: "combined facts", reason: "Same attribute" };
test("review merge, replace and archive atomically, retain sources and undo without overwriting later edits", async () => {
  const f = await fixture([
    merge,
    { kind: "replace", ids: [2, 3], value: "current", reason: "explicit correction" },
    { kind: "archive", ids: [4], reason: "obsolete" },
  ]);
  expect((await f.page()).total).toBe(5);
  const plan = await f.scan();
  expect(plan.items.length).toBe(3);
  expect((await f.page()).total).toBe(5);
  await f.send("apply", { id: plan.id, choices: [true, true, true] });
  const current = await f.evidence.catalog(owner, project);
  expect(current.map((e) => e.value).sort()).toEqual(["combined facts", "current"]);
  expect(current[0]!.sources.length).toBe(2);
  expect((await f.page()).total).toBe(2);
  expect((await f.store.list(evidenceKind, bucket)).length).toBe(5);
  await f.put(0, "later edit");
  expect((await f.page()).total).toBe(3);
  await f.send("undo", { id: plan.id });
  expect((await f.page()).total).toBe(5);
  expect((await f.evidence.catalog(owner, project)).some((e) => e.value === "later edit")).toBe(true);
  expect((await f.view()).history[0]!.undone).toBe(true);
  f.store.close();
});
test("conflicts require explicit human choice, stale clients cannot replay approval", async () => {
  const f = await fixture([{ kind: "conflict", ids: [0, 1], reason: "contradiction" }]);
  const plan = await f.scan();
  const revision = (await f.view()).revision;
  await expect(f.send("apply", { id: plan.id, choices: [true] })).rejects.toThrow();
  const id = plan.items[0]!.before[1]!.id;
  await f.send("apply", { id: plan.id, choices: [id] });
  expect((await f.evidence.catalog(owner, project)).find((e) => e.id === id)?.sources.length).toBe(2);
  await expect(f.service.command(owner, project, { action: "undo", revision, id: plan.id })).rejects.toThrow();
  f.store.close();
});
test("generation changes suppress previews, cached pages and withdrawn sources", async () => {
  const f = await fixture([merge]);
  const plan = await f.scan();
  await f.page();
  f.revoke();
  expect((await f.page()).total).toBe(0);
  expect((await f.view()).pending).toBeUndefined();
  await expect(f.send("apply", { id: plan.id, choices: [true] })).rejects.toThrow();
  f.deny();
  await expect(f.send("scan")).rejects.toThrow();
  f.store.close();
});
test("scheduler leases a single job, applies only exact duplicates and stops on undo", async () => {
  const f = await fixture(
    [
      { ...merge, value: "same fact" },
      { kind: "archive", ids: [2], reason: "transient" },
    ],
    true,
  );
  await f.send("schedule", { enabled: true });
  f.advance();
  await Promise.all([f.service.tick(), f.service.tick()]);
  expect(f.calls()).toBe(1);
  const result = await f.view();
  expect(result.pending?.items[0]!.kind).toBe("archive");
  expect(result.history[0]!.automatic).toBe(true);
  await f.send("undo", { id: result.history[0]!.id });
  expect((await f.view()).enabled).toBe(false);
  f.store.close();
});
test("incremental projection updates only modified entries and rejects an invalid model proposal", async () => {
  const f = await fixture([{ ...merge, ids: [0, 99] }]);
  const first = await f.page();
  expect(await f.page()).toBe(first);
  await f.put(7, "additional fact");
  expect((await f.page()).total).toBe(6);
  await f.scan();
  expect((await f.view()).failed).toBe(true);
  expect((await f.page()).total).toBe(6);
  f.store.close();
});

test("later approvals are protected until their own undo and older approvals become reversible again", async () => {
  const f = await fixture([merge]);
  const first = await f.scan();
  await f.send("apply", { id: first.id, choices: [true] });
  f.advance();
  const next = await f.scan();
  await f.send("apply", { id: next.id, choices: [true] });
  expect((await f.view()).history[1]!.blocked).toBe(true);
  await expect(f.send("undo", { id: first.id })).rejects.toThrow();
  await f.send("undo", { id: next.id });
  await f.send("undo", { id: first.id });
  expect((await f.page()).total).toBe(5);
  f.store.close();
});
test("isolated model port passes only facts, accepts the final response and ignores commentary", async () => {
  const { createMemoryModelReview } = await import("../../src/server/project-memory/model-review.js");
  const model = createMemoryModelReview({
    resolve: async (_, s) => s,
    select: () => ({
      run: async (input, callbacks) => {
        expect(input.tools).toEqual([]);
        expect(JSON.parse(input.prompt).facts.length).toBe(2);
        await callbacks.event?.({ kind: "message", id: "draft", phase: "commentary", text: "draft", complete: true });
        await callbacks.event?.({
          kind: "message",
          id: "final",
          phase: "final_answer",
          text: JSON.stringify({ changes: [merge] }),
          complete: true,
        });
        return { sessionId: "fixture", runId: "test", status: "completed" };
      },
    }),
  });
  expect(
    await model.consolidate!(
      owner,
      { runtimeId: "fixture", model: "m", effort: "low" },
      { facts: ["old", "new"] },
      new AbortController().signal,
    ),
  ).toEqual({ changes: [merge] });
});
test("candidate batches find duplicate values across distant topic paths", async () => {
  const { candidates } = await import("../../src/server/project-memory/consolidation-plan.js");
  const groups = new Map<string, MemoryEvidence[]>();
  for (let i = 0; i < 80; i++) {
    const key = String(i).padStart(3, "0");
    groups.set(key, [
      {
        id: key,
        key,
        title: key,
        scope: "project",
        replaces: false,
        recordedAt: i,
        conversationId: "fixture",
        messageId: key,
        generation: 1,
        value: i === 79 ? "item 0" : "item " + i,
      },
    ]);
  }
  const page = candidates(groups, 0);
  expect(page.entries.length).toBeLessThanOrEqual(40);
  expect(page.entries.some((e) => e.id === "079")).toBe(true);
  expect(page.next).toBeGreaterThan(0);
});

test("full cleanup scans the project beyond the first window without discarding earlier previews", async () => {
  const f = await fixture([merge]);
  for (let i = 5; i < 75; i++) await f.put(i, "item " + i);
  await f.send("all");
  let view = await f.view();
  for (let i = 0; i < 10 && view.running; i++) {
    await new Promise((r) => setTimeout(r, 10));
    view = await f.view();
  }
  expect(view.running).toBe(false);
  expect(view.scanned).toBe(75);
  expect(view.pendingCount).toBe(3);
  expect(f.calls()).toBe(3);
  const second = await f.send("dismiss", { id: view.pending!.id });
  expect(second.pendingCount).toBe(2);
  expect(second.pending!.id).not.toBe(view.pending!.id);
  f.store.close();
});
test("CLI separates read and organize, requires project authorization and omits facts in write responses", async () => {
  const { cliLibraryCommands } = await import("../../src/server/cli/integration/library.js");
  const { executeCliCommand } = await import("../../src/server/cli/commands.js");
  const f = await fixture([merge]);
  const application = cliLibraryCommands({
    authorize: async () => {},
    memory: { cleanup: f.service },
  } as unknown as Parameters<typeof cliLibraryCommands>[0]);
  const invoke = (verb: string, args: Record<string, unknown>, capabilities: ("memory:read" | "memory:organize")[]) =>
    executeCliCommand(
      { owner, keyId: "key", clientId: "client", projects: [project], capabilities, expiresAt: Date.now() + 5000 },
      { schema: 1, command: "memory.cleanup." + verb, args: { project, ...args } },
      {
        application,
        execute: async () => {
          throw Error();
        },
      },
      new AbortController().signal,
    );
  await expect(invoke("status", { project: "other" }, ["memory:read"])).rejects.toThrow();
  await expect(invoke("scan", { revision: 0 }, ["memory:read"])).rejects.toThrow();
  await expect(invoke("status", {}, ["memory:organize"])).rejects.toThrow();
  const result = await invoke("scan", { revision: 0 }, ["memory:organize"]);
  expect(result).not.toHaveProperty("pending");
  await f.service.close();
  const v = await f.view();
  expect(await invoke("status", {}, ["memory:read"])).toEqual(v);
  await invoke("apply", { revision: v.revision, id: v.pending!.id, payload: { choices: [true] } }, ["memory:organize"]);
  expect((await f.page()).total).toBe(4);
  f.store.close();
});
test("opaque generated identifiers never suppress otherwise eligible content or enter the model prompt", async () => {
  const { candidates } = await import("../../src/server/project-memory/consolidation-plan.js");
  const key = "cluster-allocation-summary-".repeat(3);
  const evidence: MemoryEvidence = {
    id: "source",
    key,
    scope: "project",
    value: "Three control nodes",
    title: "Cluster allocation",
    recordedAt: 100,
    conversationId: "fixture",
    messageId: "message",
    generation: 1,
    replaces: false,
  };
  const result = candidates(new Map([[entryId(key, evidence.scope), [evidence]]]), 0);
  expect(result.entries.length).toBe(1);
  expect(JSON.stringify(result.input)).not.toContain(key);
});
test("timeout reduces window and a full review can resume after the retry budget", async () => {
  const f = await fixture([], false, 3);
  for (let i = 5; i < 24; i++) await f.put(i, "fixture " + i);
  await f.send("all");
  const settle = async () => {
    for (let i = 0; i < 30; i++) {
      const view = await f.view();
      if (!view.running) return view;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error("not settled");
  };
  const interrupted = await settle();
  expect(interrupted.failure).toBe("timeout");
  expect(interrupted.resume).toBe(true);
  expect(f.calls()).toBe(3);
  await f.send("resume");
  const result = await settle();
  expect(result.failed).toBe(false);
  expect(result.scanned).toBe(24);
  expect(f.calls()).toBeGreaterThan(5);
  f.store.close();
});
test("approved facts and deferred conflicts keep independent batch and undo identities", async () => {
  const f = await fixture([merge, { kind: "conflict", ids: [2, 3], reason: "incompatible" }]);
  const plan = await f.scan();
  const updated = await f.send("apply", { id: plan.id, choices: [true, null] });
  expect(updated.pending!.items[0]!.kind).toBe("conflict");
  expect(updated.pending!.id).not.toBe(plan.id);
  expect(updated.history[0]!.items.length).toBe(1);
  const rollback = await f.send("undo", { id: plan.id });
  expect(rollback.pending!.id).toBe(updated.pending!.id);
  expect((await f.page()).total).toBe(5);
  f.store.close();
});
test("smart schedule verifies old merges without blocking on an unresolved conflict", async () => {
  const f = await fixture([merge, { kind: "conflict", ids: [2, 3], reason: "incompatible" }]);
  await f.scan();
  await f.send("schedule", { enabled: true, smart: true });
  await f.service.tick();
  const result = await f.view();
  expect(result.automaticCount).toBe(1);
  expect(result.suggestions).toBe(1);
  expect(result.pending?.items[0]?.kind).toBe("conflict");
  expect((await f.evidence.catalog(owner, project)).length).toBe(4);
  await f.service.tick();
  expect(f.calls()).toBe(2);
  expect((await f.view()).pending?.id).toBe(result.pending?.id);
  await f.send("undo", { id: result.history[0]!.id });
  expect((await f.evidence.catalog(owner, project)).length).toBe(5);
  f.store.close();
});
test("invalid verification cannot approve any proposal or overwrite a protected memory", async () => {
  const { verifiedChanges, verificationQueue } = await import("../../src/server/project-memory/consolidation-plan.js");
  const f = await fixture([merge]);
  await f.scan();
  const { groups } = await f.store.transaction((tx) => f.evidence.read(owner, project, tx));
  const { parseChanges, candidates } = await import("../../src/server/project-memory/consolidation-plan.js");
  const { entries } = candidates(groups, 0);
  const changes = parseChanges({ changes: [merge] }, entries, groups);
  expect(verifiedChanges({ approved: [0, 99] }, changes)).toEqual([]);
  expect(verifiedChanges({ approved: ["0"] }, changes)).toEqual([]);
  const batch = { changes, created: 1, policy: 1, id: "b" };
  expect(verificationQueue([batch], groups).checks.length).toBe(1);
  const first = groups.get(entries[0]!.id)![0]!;
  first.annotations = { kind: "fact", importance: 1, core: true, path: [], keywords: [], aliases: [] };
  expect(verificationQueue([batch], groups).checks.length).toBe(0);
  f.store.close();
});
