import { expect, test } from "bun:test";
import { mkdtempSync, openSync, ftruncateSync, closeSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThreadHub } from "../../src/server/conversation/thread-hub.ts";
import { mergeConversationHistory } from "../../src/client/ui-core.js";
import { ReviewDiffStore } from "../../src/server/review/state.js";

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
