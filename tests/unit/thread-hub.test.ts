import { expect, test } from "bun:test";
import { mkdtempSync, openSync, ftruncateSync, closeSync, rmSync, appendFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThreadHub } from "../../src/server/conversation/thread-hub.ts";
import { createSessionDiscovery } from "../../src/server/conversation/discovery.ts";
import { mergeConversationHistory } from "../../src/client/conversation-history/merge.js";
import { ReviewDiffStore } from "../../src/server/review/state.js";
import { createBrowserDispatch } from "../../src/server/bridge/browser-dispatch.js";
import { observeBrowserSessions } from "../../src/server/bridge/shared-session-routes.js";
import { projectSessionRequest, ProjectDirectoryPolicy } from "../../src/server/projects/directory-policy.js";

test("native history pages retain server-owned review patches without full journal reads", async () => {
  const reviews = new ReviewDiffStore();
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: tmpdir(),
    reviewDiffs: reviews,
    request: async (method) => {
      if (method === "thread/list") return { data: [{ id: "review", cwd: tmpdir() }] };
      if (method === "thread/turns/list") return { data: [{ id: "turn", status: "completed", items: [] }] };
      if (method === "thread/items/list")
        return {
          data: [
            {
              turnId: "turn",
              item: {
                id: "patch",
                type: "fileChange",
                status: "completed",
                changes: [{ path: "example.txt", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-before\n+after" }],
              },
            },
          ],
          nextCursor: null,
        };
      throw Error("Unbounded history read: " + method);
    },
  });
  await hub.readConversationHistory({ threadId: "review" });
  const entry = reviews.begin("review", "turn", "undo");
  expect(entry.diff).toContain("--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after");
  reviews.finish("review", "turn", "undo", true);
  await hub.readConversationHistory({ threadId: "review" });
  expect(() => reviews.begin("review", "turn", "undo")).toThrow("Undo is not available");
  expect(reviews.begin("review", "turn", "reapply").diff).toBe(entry.diff);
});

test("completed host questionnaires survive native history omissions, pagination and reader restart", async () => {
  for (const large of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), "completed-question-")),
      path = join(directory, "rollout.jsonl");
    const fd = openSync(path, "w");
    if (large) ftruncateSync(fd, 9 * 1024 * 1024);
    closeSync(fd);
    const question = {
      id: "question",
      type: "function_call",
      name: "request_user_input_async",
      arguments: JSON.stringify({ questions: [{ title: "Choose", options: ["A", "B"] }] }),
    };
    appendFileSync(
      path,
      "\n" +
        [
          { type: "event_msg", payload: { type: "task_started", turn_id: "question-turn" } },
          { type: "response_item", payload: question },
          { type: "event_msg", payload: { type: "task_complete", turn_id: "question-turn" } },
          { type: "event_msg", payload: { type: "task_started", turn_id: "later-turn" } },
          { type: "event_msg", payload: { type: "task_complete", turn_id: "later-turn" } },
        ]
          .map((event) => JSON.stringify(event))
          .join("\n") +
        "\n",
    );
    const turn = {
      id: "question-turn",
      status: "completed",
      items: [{ id: "reply", type: "agentMessage", text: "Question sent" }],
    };
    const makeHub = () =>
      createThreadHub({
        sharedMode: true,
        defaultSessionsRoot: directory,
        reviewDiffs: { record: () => {} },
        request: async (method) => {
          if (method === "thread/list") return { data: [{ id: "thread", path, cwd: directory }] };
          if (method === "thread/read") return { thread: { id: "thread", path, cwd: directory, turns: [turn] } };
          if (method === "thread/items/list")
            return { data: [{ turnId: turn.id, item: turn.items[0] }], nextCursor: null };
          if (method === "thread/turns/list") return { data: [{ id: turn.id, status: "completed", items: [] }] };
          throw Error(method);
        },
      });
    try {
      for (let restart = 0; restart < 2; restart++) {
        const hub = makeHub();
        const first = await hub.readConversationHistory({ threadId: "thread", limit: 20 });
        let merged = mergeConversationHistory(null, first);
        expect(merged.turns[0].items.some((item) => item.id === "question")).toBe(true);
        expect(merged.turns[0].status).toBe("completed");
        const delta = await hub.readConversationHistory({
          threadId: "thread",
          limit: 20,
          revision: merged.history.revision,
          oldestItemId: merged.history.oldestItemId,
        });
        merged = mergeConversationHistory(merged, delta);
        expect(merged.turns[0].items.filter((item) => item.id === "question")).toHaveLength(1);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("large thread/read and metadata requests never read the full native journal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bounded-thread-"));
  const path = join(directory, "large.jsonl");
  const fd = openSync(path, "w");
  ftruncateSync(fd, 2 * 1024 * 1024 * 1024);
  closeSync(fd);
  const calls: any[] = [];
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: directory,
    reviewDiffs: { record: () => {} },
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === "thread/list")
        return { data: [{ id: "large", path, cwd: directory, canAcceptDirectInput: true }] };
      if (method === "thread/items/list")
        return {
          data: [{ turnId: "turn", item: { id: "item", type: "agentMessage", text: "latest" } }],
          nextCursor: null,
        };
      if (method === "thread/turns/list") return { data: [{ id: "turn", status: "inProgress", items: [] }] };
      throw new Error(`Unbounded native operation: ${method}`);
    },
  });
  try {
    const result = await hub.readBrowserThread({ threadId: "large", includeTurns: true });
    expect(result.thread.turns[0].items.map((item) => item.id)).toEqual(["item"]);
    expect(result.history.nativePages).toBe(true);
    expect(result.thread.history.revision).toBeTruthy();
    hub.recordThreadStatus("large", { type: "active", activeFlags: [] });
    expect((await hub.getThreadMetadata("large")).status.type).toBe("active");
    hub.recordThreadStatus("large", { type: "idle" });
    expect((await hub.getThreadMetadata("large")).status.type).toBe("idle");
    const previousCalls = calls.length;
    const metadata = await hub.readBrowserThread({ threadId: "large", includeTurns: false });
    expect(metadata.thread.cwd).toBe(directory);
    expect(metadata.thread.turns).toEqual([]);
    expect(calls).toHaveLength(previousCalls);
    expect(calls.some((call) => call.method === "thread/read" || call.method === "thread/resume")).toBe(false);
    expect(calls.find((call) => call.method === "thread/turns/list").params.itemsView).toBe("notLoaded");
    expect(calls.find((call) => call.method === "thread/items/list").params.limit).toBe(1);
    const turns = await hub.readBrowserTurns({ threadId: "large", limit: 1, itemsView: "full" });
    expect(turns.data[0].items.map((item) => item.id)).toEqual(["item"]);
    expect(
      calls
        .filter((call) => call.method === "thread/turns/list")
        .every((call) => call.params.itemsView === "notLoaded"),
    ).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("only catalog responses with data can update cached thread metadata", async () => {
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: tmpdir(),
    reviewDiffs: { record: () => {} },
    request: async () => {
      throw new Error("Expected cached thread metadata");
    },
  });
  const reply = { data: [{ id: "shared-id", name: "Session", turns: [{ id: "large-turn" }] }] };
  hub.observeNativeThreadState().recordPaths(reply, "thread/list");
  hub
    .observeNativeThreadState()
    .recordPaths({ data: [{ id: "shared-id", name: "Model", status: { type: "idle" } }] }, "model/list");
  expect(await hub.getThreadMetadata("shared-id")).toMatchObject({ name: "Session" });
  expect(await hub.getThreadMetadata("shared-id")).not.toHaveProperty("turns");
});

test("changing the session root drops cached metadata and rejects a late catalog read", async () => {
  const first = Promise.withResolvers<unknown>();
  const calls: string[] = [];
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: "/previous-sessions",
    reviewDiffs: { record: () => {} },
    request: async (method) => {
      calls.push(method);
      if (calls.length === 1) return first.promise;
      return {
        data: [
          { id: "cached", cwd: "/current-workspace" },
          { id: "pending", cwd: "/current-workspace" },
        ],
      };
    },
  });
  hub.observeNativeThreadState().recordPaths({ thread: { id: "cached", cwd: "/previous-workspace" } });
  const stale = hub.getThreadMetadata("pending");
  hub.setSessionsRoot("/current-sessions");
  first.resolve({ data: [{ id: "pending", cwd: "/previous-workspace", path: "/previous-sessions/pending.jsonl" }] });
  await expect(stale).rejects.toThrow("Thread not found");
  expect((await hub.getThreadMetadata("cached")).cwd).toBe("/current-workspace");
  expect((await hub.getThreadMetadata("pending")).cwd).toBe("/current-workspace");
  expect(calls).toEqual(["thread/list", "thread/list"]);
});

test("late browser and discovery results preserve their receipts without repopulating the old thread state", async () => {
  const reviews = new ReviewDiffStore();
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: "/previous-sessions",
    reviewDiffs: reviews,
    request: async () => ({ data: [{ id: "session", cwd: "/current-workspace" }] }),
  });
  const old = {
    thread: {
      id: "session",
      cwd: "/previous-workspace",
      turns: [
        {
          id: "previous-turn",
          items: [
            {
              id: "patch",
              type: "fileChange",
              changes: [{ path: "example.txt", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-before\n+after" }],
            },
          ],
        },
      ],
    },
  };
  const browserReachedHooks = Promise.withResolvers<void>();
  const browserContinue = Promise.withResolvers<void>();
  const listed = Promise.withResolvers<unknown>();
  const remembered: unknown[] = [];
  const dispatch = createBrowserDispatch({
    isAllowedMethod: () => true,
    request: async () => old,
    pendingServerRequests: new Map(),
    sendRaw: () => {},
    broadcast: () => {},
  });
  const observation = observeBrowserSessions(dispatch, hub.observeNativeThreadState, (thread) =>
    remembered.push(thread),
  );
  dispatch.after(async () => {
    browserReachedHooks.resolve();
    await browserContinue.promise;
  });
  dispatch.after(observation.recordThread);
  dispatch.after(observation.recordReview);
  const directoryPolicy = new ProjectDirectoryPolicy(tmpdir(), false);
  const expectedCatalog = { data: [{ ...old.thread, cwd: tmpdir() }] };
  const request = projectSessionRequest(
    async () => listed.promise,
    directoryPolicy,
    hub.getThreadMetadata,
    hub.observeNativeThreadState,
  );
  const discovery = createSessionDiscovery({
    request,
    observeCatalog: () => {
      const observation = hub.observeNativeThreadState();
      return (result) => observation.recordPaths(result, "thread/list");
    },
  });

  const catalog = discovery.history({});
  const resumed = dispatch.dispatch({ type: "rpc", id: 1, method: "thread/resume", params: { threadId: "session" } });
  await browserReachedHooks.promise;
  hub.setSessionsRoot("/current-sessions");
  browserContinue.resolve();
  listed.resolve(expectedCatalog);

  expect(await resumed).toEqual({ type: "rpc/result", id: 1, result: old });
  expect((await catalog).sessions).toMatchObject([{ id: "session", cwd: tmpdir() }]);
  expect(remembered).toEqual([]);
  expect(reviews.get("session", "previous-turn")).toBeNull();
  expect((await hub.getThreadMetadata("session")).cwd).toBe("/current-workspace");
  const notification = { method: "item/started", params: { threadId: "session" } };
  expect(directoryPolicy.envelope(notification)).toBe(false);
  expect(await request("thread/list")).toEqual(expectedCatalog);
  expect(directoryPolicy.envelope(notification)).toBe(true);
});

test("a live rollout cannot be opened after its session root changes while loading a turn summary", async () => {
  const previous = mkdtempSync(join(tmpdir(), "previous-session-root-"));
  const current = mkdtempSync(join(tmpdir(), "current-session-root-"));
  const path = join(previous, "rollout.jsonl");
  const link = join(current, "rollout.jsonl");
  const fd = openSync(path, "w");
  ftruncateSync(fd, 3 * 1024 * 1024);
  closeSync(fd);
  symlinkSync(path, link);

  const started = Promise.withResolvers<void>();
  const summary = Promise.withResolvers<unknown>();
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: previous,
    reviewDiffs: { record: () => {} },
    request: async (method) => {
      expect(method).toBe("thread/turns/list");
      started.resolve();
      return summary.promise;
    },
  });

  try {
    hub.observeNativeThreadState().recordPaths({ thread: { id: "active", path } });
    const read = hub.readLiveThread("active");
    await started.promise;
    hub.setSessionsRoot(current);
    summary.resolve({ data: [{ id: "previous-turn", status: "inProgress" }] });
    await expect(read).rejects.toThrow("Thread not found");

    hub.observeNativeThreadState().recordPaths({ thread: { id: "active", path: link } });
    await expect(hub.readLiveThread("active")).rejects.toThrow("outside the Codex sessions directory");
  } finally {
    rmSync(previous, { recursive: true, force: true });
    rmSync(current, { recursive: true, force: true });
  }
});

test("small shared journals use bounded native pages and reuse unchanged reads", async () => {
  const directory = mkdtempSync(join(tmpdir(), "small-history-"));
  const path = join(directory, "rollout.jsonl");
  const fd = openSync(path, "w");
  ftruncateSync(fd, 4 * 1024 * 1024);
  closeSync(fd);
  const calls: string[] = [];
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: directory,
    reviewDiffs: { record: () => {} },
    request: async (method) => {
      calls.push(method);
      if (method === "thread/list") return { data: [{ id: "small", path, cwd: directory }] };
      if (method === "thread/items/list")
        return {
          data: [{ turnId: "turn", item: { id: "answer", type: "agentMessage", text: "Recent answer" } }],
          nextCursor: null,
        };
      if (method === "thread/turns/list") return { data: [{ id: "turn", status: "completed", items: [] }] };
      throw Error("Unbounded history read: " + method);
    },
  });
  try {
    const first = await hub.readConversationHistory({ threadId: "small", limit: 20 });
    expect(first.history.turns[0].items[0].text).toBe("Recent answer");
    expect(first.history.nativePages).toBe(true);
    const refresh = await hub.readConversationHistory({
      threadId: "small",
      limit: 100,
      revision: first.history.revision,
      oldestItemId: first.history.oldestItemId,
    });
    expect(refresh.history.turns).toEqual([]);
    expect(calls.filter((method) => method === "thread/items/list")).toHaveLength(1);
    hub.invalidateHistory("small");
    await hub.readConversationHistory({ threadId: "small", limit: 20 });
    expect(calls.filter((method) => method === "thread/items/list")).toHaveLength(2);
    hub.clearHistory();
    await hub.readConversationHistory({ threadId: "small", limit: 20 });
    expect(calls.filter((method) => method === "thread/items/list")).toHaveLength(3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("shared history falls back to bounded legacy turns for sessions missing from the catalog", async () => {
  const requests: { method: string; params: any }[] = [];
  const request = async (method: string, params: any) => {
    requests.push({ method, params });
    if (method === "thread/list") return { data: [] };
    if (method === "thread/read") {
      expect(params.includeTurns).toBe(false);
      return { thread: { id: "older", cwd: tmpdir() } };
    }
    if (method === "thread/items/list") throw new Error("thread/items/list is not supported yet");
    if (method === "thread/turns/list") {
      if (params.itemsView === "notLoaded") return { data: [] };
      expect(params.limit).toBe(1);
      expect(params.itemsView).toBe("summary");
      const turn = params.cursor || "recent";
      return {
        data: [
          {
            id: turn,
            status: "completed",
            items: [
              { id: turn + "-user", type: "userMessage" },
              { id: turn + "-reply", type: "agentMessage" },
            ],
          },
        ],
        nextCursor: params.cursor ? null : "earlier",
      };
    }
    throw Error(method);
  };
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: tmpdir(),
    reviewDiffs: { record: () => {} },
    request,
  });
  const latest = await hub.readConversationHistory({ threadId: "older", limit: 1 });
  expect(latest.history.turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual(["recent-reply"]);
  const sameTurn = await hub.readConversationHistory({
    threadId: "older",
    cursor: latest.history.nextCursor,
    limit: 1,
  });
  expect(sameTurn.history.turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual(["recent-user"]);
  const olderTurn = await hub.readConversationHistory({
    threadId: "older",
    cursor: sameTurn.history.nextCursor,
    limit: 2,
  });
  expect(olderTurn.history.turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual([
    "earlier-user",
    "earlier-reply",
  ]);
  expect(olderTurn.history.nextCursor).toBeNull();
  expect(requests.filter(({ method }) => method === "thread/items/list")).toHaveLength(1);
});

test("an empty native projection opens persisted messages and switches back when the index is available", async () => {
  const directory = mkdtempSync(join(tmpdir(), "unindexed-history-"));
  const path = join(directory, "rollout.jsonl");
  const event = (turn_id: string, id: string, type: "UserMessage" | "AgentMessage", text: string) =>
    JSON.stringify({
      type: "event_msg",
      payload: {
        type: "item_completed",
        turn_id,
        item: {
          id,
          type,
          content: [{ type: type === "UserMessage" ? "text" : "Text", text }],
        },
      },
    }) + "\n";
  let indexed = false;
  try {
    appendFileSync(path, event("old", "old-msg", "UserMessage", "旧消息"));
    appendFileSync(path, "x".repeat(2 * 1024 * 1024) + "\n");
    appendFileSync(path, event("recent", "new-msg", "AgentMessage", "最近的回复"));
    appendFileSync(path, event("recent", "partial", "AgentMessage", "Still being written").trimEnd());
    const hub = createThreadHub({
      sharedMode: true,
      defaultSessionsRoot: directory,
      reviewDiffs: { record: () => {} },
      request: async (method) => {
        if (method === "thread/list") return { data: [{ id: "unindexed", path, cwd: directory }] };
        if (method === "thread/turns/list") return { data: indexed ? [{ id: "recent", status: "completed" }] : [] };
        if (method === "thread/items/list")
          return {
            data: indexed
              ? [{ turnId: "recent", item: { id: "new-msg", type: "agentMessage", text: "最近的回复" } }]
              : [],
          };
        throw Error(method);
      },
    });
    const first = await hub.readConversationHistory({ threadId: "unindexed", limit: 1 });
    expect(first.history.turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual(["new-msg"]);
    expect(first.history.nextCursor).toBeTruthy();
    const prior = await hub.readConversationHistory({
      threadId: "unindexed",
      cursor: first.history.nextCursor,
      limit: 1,
    });
    expect(prior.history.turns.flatMap((turn) => turn.items.map((item) => item.id))).toEqual(["old-msg"]);
    expect(prior.history.nextCursor).toBeNull();
    appendFileSync(path, "\n");
    indexed = true;
    const restored = await hub.readConversationHistory({
      threadId: "unindexed",
      revision: first.history.revision,
      limit: 1,
    });
    expect(restored.history.resetLoadedHistory).toBe(true);
    await expect(
      hub.readConversationHistory({ threadId: "unindexed", cursor: first.history.nextCursor }),
    ).rejects.toThrow("History cursor expired");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an active shared thread rejoins on each connection without waking inactive history", async () => {
  const calls: unknown[] = [];
  let wrongThread = true;
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: "/unused",
    reviewDiffs: { record: () => {} },
    request: async (method, params) => {
      calls.push({ method, params });
      return { thread: { id: wrongThread ? "wrong" : "active", turns: [] } };
    },
  });
  await hub.subscribeSharedThread("stored", async () => false);
  expect(calls).toHaveLength(0);
  await expect(hub.subscribeSharedThread("active", async () => true)).rejects.toThrow("wrong thread");
  wrongThread = false;
  await Promise.all([
    hub.subscribeSharedThread("active", async () => true),
    hub.subscribeSharedThread("active", async () => true),
  ]);
  const rejoin = { method: "thread/resume", params: { threadId: "active", excludeTurns: true } };
  expect(calls).toEqual([rejoin, rejoin]);
  hub.clearSubscriptions();
  await hub.subscribeSharedThread("active", async () => true);
  expect(calls).toEqual([rejoin, rejoin, rejoin]);
});

test("a loaded reply from a superseded connection cannot trigger a rejoin", async () => {
  const calls: string[] = [];
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: "/unused",
    reviewDiffs: { record: () => {} },
    request: async (method) => {
      calls.push(method);
      return { thread: { id: "active", turns: [] } };
    },
  });
  const confirmation = Promise.withResolvers<boolean>();
  const checking = Promise.withResolvers<void>();
  const previous = hub.subscribeSharedThread("active", () => {
    checking.resolve();
    return confirmation.promise;
  });
  await checking.promise;
  hub.clearSubscriptions();
  await hub.subscribeSharedThread("active");
  confirmation.resolve(true);
  await previous;
  expect(calls).toEqual(["thread/resume"]);
});

test("opt-in history reads completed turns in range and pages past tools", async () => {
  const hub = createThreadHub({
    sharedMode: true,
    defaultSessionsRoot: tmpdir(),
    reviewDiffs: new ReviewDiffStore(),
    request: async (method, params) => {
      if (method === "thread/turns/list")
        return {
          data: ["completed", "interrupted", "inProgress", "failed", "completed"].map((status, i) => ({
            id: String(i),
            status,
            startedAt: i === 4 ? 1 : 1700000000,
          })),
        };
      if (method !== "thread/items/list") throw Error("unexpected request");
      const { turnId, cursor } = params as { turnId: string; cursor?: string };
      expect(turnId).toBe("0");
      return {
        data: [{ turnId, item: { type: cursor ? "userMessage" : "commandExecution", id: cursor ? "user" : "tool" } }],
        nextCursor: cursor ? null : "prev",
      };
    },
  });
  expect(await hub.readCompletedTurns("t", 1699999999000)).toEqual([
    { id: "0", startedAt: 1700000000000, items: [{ type: "userMessage", id: "user" }] },
  ]);
});
