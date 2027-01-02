import { memoryPriority } from "../../src/server/project-memory/priority.js";
import { organizationCli } from "../../src/server/project-memory/organization-tools.js";
import { runDueMemory } from "../support/memory-organization.js";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HarnessError } from "../../src/shared/harness/contracts.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { JsonlHarnessHistory } from "../../src/server/harness/storage/history.js";
import { NativeMemoryJournal, type NativeMemoryJournalEvent } from "../../src/server/project-memory/native-journal.js";
import { nativeMemoryKind } from "../../src/server/project-memory/records.js";
import { createProjectMemory } from "../../src/server/project-memory/service.js";
import { memoryFixtureOrganizer, memoryFixturePolicy } from "../support/memory-organization.js";

test("native memory journals completed turns from the enabled interval and resumes after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "panda-native-memory-"));
  const metadata = new SQLiteHarnessMetadata(join(directory, "memory.sqlite"));
  let now = Date.now();
  const history = new JsonlHarnessHistory(directory, () => now);
  const destination = { owner: "owner", id: "native-thread", projectId: "atlas", cwd: directory };
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async () => {},
    now: () => now,
    models: memoryFixtureOrganizer,
    legacyMembership: async (id) =>
      id === destination.id ? { projectId: destination.projectId, checkpoint: null } : null,
  });
  let journal = new NativeMemoryJournal(metadata, history, memory, () => now);
  const cause = (method: "turn/started" | "turn/completed", turnId: string, text?: string) => {
    now++;
    journal.observe({
      method,
      params: {
        threadId: destination.id,
        turn: {
          id: turnId,
          ...(method === "turn/completed" ? { status: "completed" } : {}),
          ...(text
            ? { items: [{ id: "item-" + turnId, type: "userMessage", content: [{ type: "text", text }] }] }
            : {}),
        } as { id: string },
      },
    });
  };
  const drain = async () => {
    await journal.close();
    journal = new NativeMemoryJournal(metadata, history, memory, () => now);
    await memory.organization.processPending();
  };
  async function waitForEntries(count: number) {
    for (let index = 0; index < 80; index++) {
      const entries = await memory.catalog(destination.owner, destination.projectId);
      if (entries.length >= count) return entries;
      await Bun.sleep(25);
    }
    return memory.catalog(destination.owner, destination.projectId);
  }
  try {
    await memory.policies.configure(destination.owner, destination.projectId, {
      revision: 0,
      write: true,
      recall: true,
      model: memoryFixturePolicy,
    });
    expect((await journal.view(destination)).enabled).toBe(false);
    cause("turn/started", "already-running");
    await drain();
    await journal.configure(destination, 0, true);
    cause("turn/completed", "already-running", "Project convention: old turn = never recorded");
    cause("turn/started", "new-turn");
    now++;
    journal.observe({
      method: "item/completed",
      params: {
        threadId: destination.id,
        turnId: "new-turn",
        item: {
          id: "current-user",
          type: "userMessage",
          content: [{ type: "text", text: "Project convention: archive interval = once a week" }],
        },
      },
    });
    // The item was journaled by the previous process, and completion can arrive after it restarts.
    await drain();
    cause("turn/completed", "new-turn");
    cause("turn/completed", "new-turn");
    await drain();
    const expected = await waitForEntries(1);
    expect(expected.map(({ key, value }) => ({ key, value }))).toEqual([
      { key: "archive-interval", value: "once a week" },
    ]);
    expect(expected[0]!.sources).toHaveLength(1);
    const entry = expected[0]!.sources[0]!;
    const before = await journal.view(destination);
    expect(before.contributed).toBe(1);
    cause("turn/started", "interrupted-by-pause");
    await drain();
    await journal.configure(destination, before.revision, false);
    cause("turn/completed", "interrupted-by-pause", "Project convention: paused remark = must stay out");
    cause("turn/started", "pause");
    cause("turn/completed", "pause", "Project convention: paused remark = must stay out");
    await drain();
    const paused = await journal.view(destination);
    expect(paused.paused).toBe(true);
    await journal.configure(destination, paused.revision, true);
    cause("turn/started", "resumed");
    cause("turn/completed", "resumed", "Project convention: active remark = included");
    await drain();
    expect((await waitForEntries(2)).map(({ key }) => key).sort()).toEqual(["active-remark", "archive-interval"]);
    const source = await memory.sourceHistory.sourceLocation(
      destination.owner,
      destination.projectId,
      entry.conversationId,
      entry.messageId,
    );
    expect(source.message.text).toBe("Project convention: archive interval = once a week");
    await expect(
      memory.sourceHistory.sourceLocation("other-owner", destination.projectId, entry.conversationId, entry.messageId),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    await journal.close();
    await memory.close();
    await metadata.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 30000);

test("native memory enforces current contribute authorization, purges pending on revocation, audits without text and recovers on re-authorization", async () => {
  const directory = await mkdtemp(join(tmpdir(), "panda-native-memory-auth-"));
  const metadata = new SQLiteHarnessMetadata(join(directory, "memory.sqlite"));
  let now = Date.now();
  let denied = false;
  let authorizationCalls = 0;
  const audits: NativeMemoryJournalEvent[] = [];
  const history = new JsonlHarnessHistory(directory, () => now);
  const destination = { owner: "owner", id: "native-auth-thread", projectId: "atlas", cwd: directory };
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async (_source, access) => {
      authorizationCalls++;
      if (denied && access === "contribute") throw new HarnessError("forbidden", 403);
    },
    now: () => now,
    models: memoryFixtureOrganizer,
    legacyMembership: async (id) =>
      id === destination.id ? { projectId: destination.projectId, checkpoint: null } : null,
  });
  let journal = new NativeMemoryJournal(
    metadata,
    history,
    memory,
    () => now,
    (event) => audits.push(event),
  );
  const drain = async () => {
    await journal.close();
    journal = new NativeMemoryJournal(
      metadata,
      history,
      memory,
      () => now,
      (event) => audits.push(event),
    );
    await memory.organization.processPending();
  };
  try {
    await memory.policies.configure(destination.owner, destination.projectId, {
      revision: 0,
      write: true,
      recall: true,
      model: memoryFixturePolicy,
    });
    // Unauthorized enable is rejected directly.
    denied = true;
    await expect(journal.configure(destination, 0, true)).rejects.toMatchObject({ status: 403 });
    denied = false;

    await journal.configure(destination, 0, true);
    // Stage an in-progress turn while authorized.
    now++;
    journal.observe({
      method: "turn/started",
      params: { threadId: destination.id, turn: { id: "turn-before-revoke" } },
    });
    now++;
    journal.observe({
      method: "item/completed",
      params: {
        threadId: destination.id,
        turnId: "turn-before-revoke",
        item: {
          id: "staged-item",
          type: "userMessage",
          content: [{ type: "text", text: "Project convention: staged secret = before revoke" }],
        },
      },
    });
    await drain();
    expect(
      (await metadata.list(nativeMemoryKind, destination.owner)).some((row) => row.data.includes("staged secret")),
    ).toBe(true);

    // Revoke contribute authorization while membership and source config remain active.
    const beforeRevoke = await journal.view(destination);
    authorizationCalls = 0;
    denied = true;
    // Idempotent enable must still verify current contribute authorization before returning.
    await expect(journal.configure(destination, beforeRevoke.revision, true)).rejects.toMatchObject({ status: 403 });
    expect(authorizationCalls).toBe(1);
    authorizationCalls = 0;
    now++;
    journal.observe({
      method: "item/completed",
      params: {
        threadId: destination.id,
        turnId: "turn-before-revoke",
        item: {
          id: "revoked-item",
          type: "userMessage",
          content: [{ type: "text", text: "Project convention: revoked secret = never stage" }],
        },
      },
    });
    now++;
    journal.observe({
      method: "turn/started",
      params: { threadId: destination.id, turn: { id: "turn-while-revoked" } },
    });
    now++;
    journal.observe({
      method: "turn/completed",
      params: {
        threadId: destination.id,
        turn: {
          id: "turn-while-revoked",
          status: "completed",
          items: [
            {
              id: "revoked-turn-item",
              type: "userMessage",
              content: [{ type: "text", text: "Project convention: revoked turn = never commit" }],
            },
          ],
        } as { id: string },
      },
    });
    await drain();
    expect(authorizationCalls).toBeGreaterThan(0);
    const rowsAfterRevoke = await metadata.list(nativeMemoryKind, destination.owner);
    expect(rowsAfterRevoke.some((row) => row.data.includes("staged secret"))).toBe(false);
    expect(rowsAfterRevoke.some((row) => row.data.includes("revoked secret"))).toBe(false);
    expect(rowsAfterRevoke.some((row) => row.data.includes("revoked turn"))).toBe(false);
    expect(await memory.catalog(destination.owner, destination.projectId)).toEqual([]);
    expect(audits.some((event) => event.kind === "authorizationDenied" && event.clearedPending)).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("secret");
    expect(JSON.stringify(audits)).not.toContain("revoked turn");

    // Re-authorization recovers for new turns without resurrecting the purged turn.
    denied = false;
    now++;
    journal.observe({
      method: "turn/completed",
      params: { threadId: destination.id, turn: { id: "turn-before-revoke", status: "completed" } as { id: string } },
    });
    now++;
    journal.observe({
      method: "turn/started",
      params: { threadId: destination.id, turn: { id: "turn-after-restore" } },
    });
    now++;
    journal.observe({
      method: "turn/completed",
      params: {
        threadId: destination.id,
        turn: {
          id: "turn-after-restore",
          status: "completed",
          items: [
            {
              id: "restored-item",
              type: "userMessage",
              content: [{ type: "text", text: "Project convention: recovery cadence = hourly" }],
            },
          ],
        } as { id: string },
      },
    });
    await drain();
    let entries = await memory.catalog(destination.owner, destination.projectId);
    for (let index = 0; index < 80 && entries.length < 1; index++) {
      await Bun.sleep(25);
      entries = await memory.catalog(destination.owner, destination.projectId);
    }
    expect(entries.map(({ key, value }) => ({ key, value }))).toEqual([{ key: "recovery-cadence", value: "hourly" }]);

    // Disabling/pausing remains allowed even after contribute authorization is revoked.
    const currentView = await journal.view(destination);
    denied = true;
    const pausedView = await journal.configure(destination, currentView.revision, false);
    expect(pausedView.paused).toBe(true);
  } finally {
    await journal.close();
    await memory.close();
    await metadata.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 30000);

test("project opt-in accepts cited final conclusions only and preserves user-only defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "panda-final-memory-"));
  const metadata = new SQLiteHarnessMetadata(join(directory, "memory.sqlite"));
  let now = Date.now();
  const history = new JsonlHarnessHistory(directory, () => now);
  const destination = { owner: "owner", id: "native-summary", projectId: "atlas", cwd: directory };
  const { owner, projectId } = destination;
  let final = "The array uses RAID 6.";
  const seen: string[] = [];
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async () => {},
    now: () => now,
    models: {
      ...memoryFixtureOrganizer,
      async organize(_owner, _selection, context) {
        const cli = organizationCli({ ...context, job: "c".repeat(32) });
        const source = context.sources[0]!;
        if (source.summaryId) {
          expect(source.assistant).toContain(final);
          expect(source.assistant).not.toContain("password");
          expect(source.assistant).not.toContain("Running diagnostics");
        }
        seen.push(source.summaryId ? final : "user");
        const submit = (quote: string) =>
          cli.submit(
            JSON.stringify({
              entries: [
                {
                  sourceId: source.summaryId ?? "unknown",
                  key: "array",
                  title: "阵列类型",
                  value: "[AI 2026-01-01] " + final,
                  quote,
                },
              ],
            }),
          );
        await expect(submit("Running diagnostics")).rejects.toBeDefined();
        if (source.user === "阵列类型很重要，请记住") {
          const prior = context.existing.find((entry) => entry.title === "阵列类型")!;
          await cli.submit(
            JSON.stringify({
              entries: [
                { action: "confirm", sourceId: source.id, key: prior.key, value: prior.value, quote: source.user },
              ],
            }),
          );
          return cli.result()!;
        }
        if (!source.summaryId) {
          await expect(submit(final)).rejects.toBeDefined();
          return [];
        }
        await submit(final);
        return cli.result()!;
      },
    },
    legacyMembership: async (id) => (id === destination.id ? { projectId, checkpoint: null } : null),
  });
  let journal = new NativeMemoryJournal(metadata, history, memory, () => now);
  async function turn(id: string, question = "Summarize the result?") {
    for (const method of ["turn/started", "turn/completed"] as const) {
      now++;
      journal.observe({
        method,
        params: {
          threadId: destination.id,
          turn: {
            id,
            ...(method === "turn/completed"
              ? {
                  status: "completed",
                  items: [
                    { id: "q-" + id, type: "userMessage", content: [{ type: "text", text: question }] },
                    {
                      id: "a-" + id,
                      type: "agentMessage",
                      phase: "final_answer",
                      text:
                        "正在排查\n".repeat(480) +
                        "~~~sh\ncommand\n~~~\n重建进度 89%\n" +
                        final +
                        "\npassword: placeholder",
                    },
                    { id: "c-" + id, type: "agentMessage", phase: "commentary", text: "Running diagnostics" },
                  ],
                }
              : {}),
          } as { id: string },
        },
      });
    }
    await journal.close();
    journal = new NativeMemoryJournal(metadata, history, memory, () => now);
    await memory.organization.close();
    await runDueMemory(metadata, memory);
  }
  try {
    const first = await memory.policies.configure(owner, projectId, {
      revision: 0,
      write: true,
      recall: true,
      model: memoryFixturePolicy,
    });
    await journal.configure(destination, 0, true);
    await turn("one");
    expect(await memory.catalog(owner, projectId)).toHaveLength(0);
    const on = await memory.policies.configure(owner, projectId, { ...first, assistantSummaries: true });
    await turn("two", '请记住部署情况\nAttached file: "deployment.md"\n/attachments/input/' + "a".repeat(54));
    expect(seen).toEqual(["user", final]);
    const entries = await memory.catalog(owner, projectId);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!.sources[0]!;
    expect(entries[0]!.value?.match(/\[AI /gu)).toHaveLength(1);
    const view = await memory.sourceHistory.sourceLocation(owner, projectId, entry.conversationId, entry.messageId);
    expect(view.message.text).toBe("[AI] " + final);
    final = "The array now uses RAID 10.";
    await turn("updated", "password: removed");
    const updated = await memory.catalog(owner, projectId);
    expect(updated).toHaveLength(1);
    expect(updated[0]?.value).toContain("RAID 10");
    expect(updated[0]?.value).not.toContain("RAID 6");
    expect(updated[0]?.id).toBe(entries[0]?.id);
    expect(updated[0]?.version).not.toBe(entries[0]?.version);
    await memory.policies.configure(owner, projectId, { ...on, assistantSummaries: false });
    await turn("three");
    expect(seen.slice(-2)).toEqual([final, "user"]);
    await turn("confirm", "阵列类型很重要，请记住");
    const confirmed = (await memory.catalog(owner, projectId))[0]!;
    expect(confirmed.confirmations).toBe(1);
    expect(confirmed.version).toBe(updated[0]!.version);
    await turn("negative", "阵列类型不正确");
    expect((await memory.catalog(owner, projectId))[0]!.confirmations).toBe(1);
    expect(await memory.catalog(owner, projectId)).toHaveLength(1);
  } finally {
    await journal.close();
    await memory.close();
    await metadata.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 30000);

test("confirmed evidence renews a bounded ranking bonus with a 90 day half-life", () => {
  const now = 180 * 86400000;
  expect(memoryPriority({ recordedAt: 0 }, now)).toBeCloseTo(0.02);
  expect(memoryPriority({ recordedAt: now }, now)).toBeCloseTo(0.08);
  expect(memoryPriority({ recordedAt: now, confirmations: 1 }, now)).toBeCloseTo(0.12);
  expect(memoryPriority({ recordedAt: now, confirmations: 50 }, now)).toBeCloseTo(0.2);
});

test("native activation atomically queues only explicitly selected history and never reimports on resume", async () => {
  const directory = await mkdtemp(join(tmpdir(), "native-opt-in-"));
  const metadata = new SQLiteHarnessMetadata(join(directory, "memory.sqlite"));
  const history = new JsonlHarnessHistory(directory, Date.now);
  const destination = { id: "native-opt", owner: "owner", projectId: "atlas", cwd: directory };
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async () => {},
    models: memoryFixtureOrganizer,
    legacyMembership: async () => ({ projectId: "atlas", checkpoint: null }),
  });
  const journal = new NativeMemoryJournal(metadata, history, memory);
  const turn = {
    id: "completed",
    startedAt: Date.now() - 10000,
    items: [
      {
        type: "userMessage",
        id: "u",
        content: [{ type: "text", text: "Project convention: cache window = three days" }],
      },
      { type: "agentMessage", id: "comment", phase: "commentary", text: "private commentary" },
    ],
  };
  const input = { days: 7 as const, turns: [turn, turn, { ...turn, id: "old", startedAt: Date.now() - 9 * 86400000 }] };
  try {
    await expect(journal.configure(destination, 0, true, input)).rejects.toThrow();
    expect((await journal.view(destination)).enabled).toBe(false);
    await memory.policies.configure("owner", "atlas", {
      revision: 0,
      write: true,
      recall: true,
      model: memoryFixturePolicy,
    });
    const state = await journal.configure(destination, 0, true, input);
    expect(state.task?.state).toBe("queued");
    const rows = await metadata.list(nativeMemoryKind, "owner");
    expect(JSON.parse(rows[0]!.data).lastSeq).toBe(1);
    await journal.configure(destination, state.revision, false);
    await expect(journal.configure(destination, state.revision + 1, true, input)).rejects.toThrow();
    expect((await journal.view(destination)).paused).toBe(true);
  } finally {
    await journal.close();
    await memory.close();
    await metadata.close();
    await rm(directory, { force: true, recursive: true });
  }
});
