import { changedTurns, equalSnapshot } from "../../src/client/conversation-history/changes.js";
import { test, expect } from "bun:test";
import { createConversationHistory } from "../../src/server/conversation/history.js";
import { mergeConversationHistory } from "../../src/client/conversation-history/merge.js";

const fixture = (count = 250) => ({
  id: "A",
  path: "/unused",
  turns: [
    {
      id: "turn",
      status: "inProgress",
      items: Array.from({ length: count }, (_, index) => ({
        id: `item-${index}`,
        type: "agentMessage",
        text: `message ${index}`,
      })),
    },
  ],
});
test("bounded history pages and unchanged versions avoid rereads and preserve chronology", async () => {
  let thread = fixture(),
    reads = 0,
    stamp = "one";
  const service = createConversationHistory({
    readThread: async () => {
      reads++;
      return structuredClone(thread);
    },
    fingerprint: () => stamp,
  });
  const first = await service.read({ threadId: "A" });
  expect(first.history.turns[0].items.length).toBe(100);
  expect(first.history.turns[0].items[0].id).toBe("item-150");
  let local = mergeConversationHistory(null, first);
  const unchanged = await service.read({ threadId: "A", ...local.history });
  expect(unchanged.history.mode).toBe("delta");
  expect(unchanged.history.turns).toEqual([]);
  expect(reads).toBe(1);
  const older = await service.read({ threadId: "A", cursor: first.history.nextCursor });
  local = mergeConversationHistory(local, older, { page: true });
  expect(local.turns[0].items.length).toBe(200);
  expect(local.turns[0].items[0].id).toBe("item-50");
  expect(local.history.revision).toBe(first.history.revision);
  thread.turns[0].items[249].text = "updated";
  thread.turns[0].items.push({ id: "item-250", type: "agentMessage", text: "new" });
  thread.turns[0].status = "completed";
  stamp = "two";
  const delta = await service.read({
    threadId: "A",
    revision: local.history.revision,
    oldestItemId: local.history.oldestItemId,
  });
  expect(delta.history.mode).toBe("delta");
  expect(delta.history.turns[0].items.map((item) => item.id)).toEqual(["item-249", "item-250"]);
  local = mergeConversationHistory(local, delta);
  expect(local.turns[0].items.length).toBe(201);
  expect(local.turns[0].status).toBe("completed");
  expect(local.turns[0].items.at(-2)?.text).toBe("updated");
  const finalPage = await service.read({ threadId: "A", cursor: local.history.nextCursor });
  local = mergeConversationHistory(local, finalPage, { page: true });
  expect(local.turns[0].items.length).toBe(251);
  expect(local.history.nextCursor).toBeNull();
});
test("deleted items, invalidation and large change bursts remain bounded", async () => {
  let thread = fixture();
  const service = createConversationHistory({ readThread: async () => structuredClone(thread), fingerprint: () => 1 });
  const first = await service.read({ threadId: "A" });
  thread.turns[0].items.splice(200, 1);
  service.invalidate("A");
  const delta = await service.read({
    threadId: "A",
    revision: first.history.revision,
    oldestItemId: first.history.oldestItemId,
  });
  expect(delta.history.removedItemIds).toEqual(["turn:item-200"]);
  expect(mergeConversationHistory(mergeConversationHistory(null, first), delta).turns[0].items.length).toBe(99);
  thread.turns[0].items.push(
    ...Array.from({ length: 200 }, (_, i) => ({ id: `new-${i}`, type: "agentMessage", text: "new" })),
  );
  service.invalidate("A");
  const burst = await service.read({
    threadId: "A",
    revision: delta.history.revision,
    oldestItemId: delta.history.oldestItemId,
  });
  expect(burst.history.mode).toBe("snapshot");
  expect(burst.history.turns[0].items.length).toBe(100);
  await expect(service.read({ threadId: "A", limit: 1000 })).rejects.toThrow("History limit");
});
test("a refreshed snapshot does not discard already loaded older pages", () => {
  const previous = {
    id: "A",
    turns: [{ id: "turn", items: Array.from({ length: 200 }, (_, index) => ({ id: `item-${index}` })) }],
    history: { revision: "old", oldestItemId: "turn:item-0", nextCursor: null, totalItems: 200 },
  };
  const refreshed = {
    thread: { id: "A" },
    history: {
      mode: "snapshot",
      revision: "new",
      oldestItemId: "turn:item-100",
      nextCursor: "turn:item-100",
      totalItems: 200,
      turns: [
        {
          id: "turn",
          historyOrder: 0,
          items: Array.from({ length: 100 }, (_, index) => ({ id: `item-${index + 100}` })),
        },
      ],
    },
  };
  const merged = mergeConversationHistory(previous, refreshed);
  expect(merged.turns[0].items).toHaveLength(200);
  expect(merged.history.oldestItemId).toBe("turn:item-0");
});

test("empty latest turns retain their execution state in initial history and status-only refreshes", async () => {
  let status = "inProgress",
    stamp = "started";
  const service = createConversationHistory({
    fingerprint: () => stamp,
    readThread: async () => ({ id: "A", turns: [{ id: "empty", status, items: [] }] }),
  });
  let first = await service.read({ threadId: "A" }),
    local = mergeConversationHistory(null, first);
  expect(local.turns.at(-1)).toMatchObject({ id: "empty", status: "inProgress", items: [] });
  status = "completed";
  stamp = "finished";
  local = mergeConversationHistory(local, await service.read({ threadId: "A", ...local.history }));
  expect(local.turns.at(-1).status).toBe("completed");
});

test("rejects invalid cache capacity before any read", () => {
  const readThread = async () => fixture();
  for (const maxThreads of [-1, 0.5, Infinity, NaN])
    expect(() => createConversationHistory({ readThread, maxThreads })).toThrow("Invalid history cache size");
});

test("reconnect isolates in-flight history and keeps joining the new read", async () => {
  const outdated = Promise.withResolvers<ReturnType<typeof fixture>>();
  const refreshed = Promise.withResolvers<ReturnType<typeof fixture>>();
  let reads = 0;
  const service = createConversationHistory({
    readThread: () => (reads++ === 0 ? outdated.promise : refreshed.promise),
    fingerprint: () => "same-file-signature",
  });
  const old = service.read({ threadId: "A" });
  service.clear();
  const current = service.read({ threadId: "A" });
  expect(reads).toBe(2);

  outdated.resolve(fixture(1));
  expect((await old).history.totalItems).toBe(1);

  const joined = service.read({ threadId: "A" });
  expect(reads).toBe(2);
  refreshed.resolve(fixture(2));
  expect((await current).history.totalItems).toBe(2);
  expect((await joined).history.totalItems).toBe(2);
  expect((await service.read({ threadId: "A" })).history.totalItems).toBe(2);
  expect(reads).toBe(2);
});

test("one streamed update reuses the rest of a long history and detects equal-length edits", () => {
  const turns = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    status: "completed",
    items: [{ id: "body", type: "agentMessage", text: "first" }],
  }));
  const updated = { id: "999", status: "completed", items: [{ id: "body", type: "agentMessage", text: "other" }] };
  const merged = mergeConversationHistory(
    { id: "A", turns },
    { thread: { id: "A" }, history: { mode: "delta", turns: [updated], removedItemIds: [] } },
  );
  expect(merged.turns.slice(0, -1).every((turn, i) => turn === turns[i])).toBe(true);
  expect(changedTurns(turns, merged.turns)).toEqual([updated]);
  expect(changedTurns(merged.turns, structuredClone(merged.turns))).toEqual([]);
  expect(equalSnapshot({ a: null, b: [] }, { b: [], a: null })).toBe(true);
  expect(equalSnapshot({ a: null }, { b: null })).toBe(false);
});
