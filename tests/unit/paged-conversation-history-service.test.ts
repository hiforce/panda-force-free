import { expect, test } from "bun:test";
import { createPagedConversationHistory, readNativeItemPage } from "../../src/server/conversation/paged-history.js";
import { mergeConversationHistory } from "../../src/client/conversation-history/merge.js";
import { assembleHistory } from "../../src/client/application/history.js";

function cachedHistoryFixture() {
  let signature: string | null = "original";
  let text = "Original reply";
  let hold: Promise<void> = Promise.resolve();
  let itemReads = 0;
  const service = createPagedConversationHistory({
    getThread: async (id) => ({ id }),
    fingerprint: () => signature,
    request: async (method) => {
      if (method === "thread/turns/list") return { data: [{ id: "turn", status: "completed", items: [] }] };
      itemReads++;
      const response = {
        data: [{ turnId: "turn", item: { id: "reply", type: "agentMessage", text } }],
        nextCursor: null,
      };
      await hold;
      return response;
    },
  });
  return {
    service,
    reads: () => itemReads,
    change(value: string, mark: string | null) {
      text = value;
      signature = mark;
    },
    hold() {
      hold = new Promise<void>((resolve) => {
        this.release = resolve;
      });
    },
    release: () => {},
  };
}

test("latest native pages coalesce concurrent reads and refresh after the journal changes", async () => {
  const fixture = cachedHistoryFixture();
  fixture.hold();
  const first = fixture.service.read({ threadId: "A", limit: 20 });
  const concurrent = fixture.service.read({ threadId: "A", limit: 100 });
  expect(fixture.reads()).toBe(1);
  fixture.release();
  const [initial, shared] = await Promise.all([first, concurrent]);
  expect(shared).toEqual(initial);
  await fixture.service.read({ threadId: "A", limit: 20 });
  expect(fixture.reads()).toBe(1);
  fixture.change("Updated reply", "updated");
  const updated = await fixture.service.read({ threadId: "A", limit: 20, revision: initial.history.revision });
  expect(updated.history.turns[0].items[0].text).toBe("Updated reply");
  expect(fixture.reads()).toBe(2);
  fixture.change("No journal fingerprint", null);
  await fixture.service.read({ threadId: "A" });
  await fixture.service.read({ threadId: "A" });
  expect(fixture.reads()).toBe(4);
});

test("notifications and reconnects during a read cannot repopulate the latest-page cache", async () => {
  for (const reset of ["invalidate", "clear"] as const) {
    const fixture = cachedHistoryFixture();
    fixture.hold();
    const stale = fixture.service.read({ threadId: "A" });
    if (reset === "invalidate") fixture.service.invalidate("A");
    else fixture.service.clear();
    fixture.change("Reply after notification", "original");
    fixture.release();
    await stale;
    const current = await fixture.service.read({ threadId: "A" });
    expect(current.history.turns[0].items[0].text).toBe("Reply after notification");
    expect(fixture.reads()).toBe(2);
  }
});

test("a journal change during a read cannot leave a stale cached page", async () => {
  const fixture = cachedHistoryFixture();
  fixture.hold();
  const stale = fixture.service.read({ threadId: "A" });
  fixture.change("Reply persisted during read", "changed");
  fixture.release();
  await stale;
  const current = await fixture.service.read({ threadId: "A" });
  expect(current.history.turns[0].items[0].text).toBe("Reply persisted during read");
  expect(fixture.reads()).toBe(2);
});

test("native pages preserve older history and item order during live refreshes", async () => {
  let items = Array.from({ length: 6 }, (_, i) => ({
    turnId: "turn",
    item: { id: `i${i}`, type: "agentMessage", text: `${i}` },
  }));
  const calls: string[] = [];
  const service = createPagedConversationHistory({
    getThread: async (id) => ({ id }),
    request: async (method, params) => {
      calls.push(method);
      if (method === "thread/turns/list") return { data: [{ id: "turn", status: "inProgress", items: [] }] };
      if (method !== "thread/items/list") throw new Error("Full history must not be read");
      const end = params.cursor ? items.findIndex((x) => x.item.id === params.cursor) : items.length;
      const start = Math.max(0, end - params.limit);
      return { data: items.slice(start, end).reverse(), nextCursor: start ? items[start].item.id : null };
    },
  });
  const first = await service.read({ threadId: "A", limit: 2 });
  let local = mergeConversationHistory(null, first);
  const older = await service.read({ threadId: "A", cursor: first.history.nextCursor, limit: 2 });
  local = mergeConversationHistory(local, older, { page: true });
  expect(local.turns[0].items.map((x) => x.id)).toEqual(["i2", "i3", "i4", "i5"]);
  const olderCursor = local.history.nextCursor;
  items.push({ turnId: "turn", item: { id: "i6", type: "agentMessage", text: "latest" } });
  local = mergeConversationHistory(
    local,
    await service.read({
      threadId: "A",
      revision: local.history.revision,
      oldestItemId: local.history.oldestItemId,
      limit: 2,
    }),
  );
  expect(local.turns[0].items.map((x) => x.id)).toEqual(["i2", "i3", "i4", "i5", "i6"]);
  expect(local.history.nextCursor).toBe(olderCursor);
  local = mergeConversationHistory(
    local,
    await service.read({ threadId: "A", cursor: local.history.nextCursor, limit: 2 }),
    { page: true },
  );
  expect(local.turns[0].items.map((x) => x.id)).toEqual(["i0", "i1", "i2", "i3", "i4", "i5", "i6"]);
  // Cached legacy/restarted readers use different item ranks. Start a fresh
  // visible window rather than interleaving their ranks with native pages.
  const migrated = await service.read({ threadId: "A", revision: "legacy-reader", limit: 2 });
  expect(migrated.history.resetLoadedHistory).toBe(true);
  expect(mergeConversationHistory(local, migrated).turns[0].items.map((x) => x.id)).toEqual(["i5", "i6"]);
  service.clear();
  await expect(service.read({ threadId: "A", cursor: olderCursor })).rejects.toThrow("cursor expired");
  await expect(service.read({ threadId: "B", cursor: olderCursor })).rejects.toThrow("cursor expired");
  expect(calls.every((method) => method !== "thread/read")).toBe(true);
});

test("slow item pages return progress promptly and their cursor resumes without skipping", async () => {
  let elapsed = 0;
  const request = async (method, params) => {
    expect(method).toBe("thread/items/list");
    expect(params.limit).toBe(1);
    elapsed += 1200;
    const index = Number(params.cursor || 0);
    return {
      data: [{ turnId: "turn", item: { id: `i${index}`, type: "agentMessage" } }],
      nextCursor: index < 4 ? String(index + 1) : null,
    };
  };
  const first = await readNativeItemPage(request, { threadId: "slow", limit: 20, now: () => elapsed });
  expect(first.data.map((record) => record.item.id)).toEqual(["i0", "i1"]);
  expect(first.nextCursor).toBe("2");
  const second = await readNativeItemPage(request, {
    threadId: "slow",
    cursor: first.nextCursor,
    limit: 20,
    now: () => elapsed,
  });
  expect(second.data.map((record) => record.item.id)).toEqual(["i2", "i3"]);
  const last = await readNativeItemPage(request, {
    threadId: "slow",
    cursor: second.nextCursor,
    limit: 20,
    now: () => elapsed,
  });
  expect(last.data.map((record) => record.item.id)).toEqual(["i4"]);
  expect(last.nextCursor).toBeNull();
});

test("latest metadata-only turns survive snapshots, status-only deltas and later item persistence", async () => {
  let newest = { id: "new", status: "inProgress", items: [] };
  let records = [{ turnId: "old", item: { id: "old-message", type: "agentMessage", text: "Previous reply" } }];
  const service = createPagedConversationHistory({
    getThread: async () => ({ id: "A", status: { type: "active" } }),
    request: async (method, params) => {
      if (method === "thread/turns/list") return { data: [newest, { id: "old", status: "completed", items: [] }] };
      const index = Number(params.cursor) || 0;
      return {
        data: records.slice(index, index + 1),
        nextCursor: index + 1 < records.length ? String(index + 1) : null,
      };
    },
  });
  let response = await service.read({ threadId: "A" }),
    local = mergeConversationHistory(null, response);
  expect(local.turns.at(-1)).toMatchObject({ id: "new", status: "inProgress", items: [] });
  newest = { ...newest, status: "completed" };
  response = await service.read({ threadId: "A", ...local.history });
  local = mergeConversationHistory(local, response);
  expect(response.history.mode).toBe("delta");
  expect(local.turns.at(-1).status).toBe("completed");
  records = [{ turnId: "new", item: { id: "new-message", type: "agentMessage", text: "Current reply" } }, ...records];
  local = mergeConversationHistory(local, await service.read({ threadId: "A", ...local.history }));
  expect(local.turns.filter((turn) => turn.id === "new")).toHaveLength(1);
  expect(local.turns.at(-1).items.map((item) => item.id)).toEqual(["new-message"]);
});

test("native history rejects a repeated input cursor even when the response is empty", async () => {
  let requests = 0;
  await expect(
    readNativeItemPage(
      async () => {
        requests++;
        return { data: [], nextCursor: "stalled-tail" };
      },
      { threadId: "A", cursor: "stalled-tail" },
    ),
  ).rejects.toThrow("Native history cursor did not advance");
  expect(requests).toBe(1);
});

test("an older history page cannot commit after its conversation changes sources", async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let legacy = true;
  const history = createPagedConversationHistory({
    getThread: async (id) => ({ id }),
    request: async (method, params) => {
      if (method === "thread/items/list") {
        if (legacy) throw new Error("thread/items/list is not supported yet");
        return { data: [{ turnId: "native", item: { id: "live", type: "agentMessage", text: "Native" } }] };
      }
      if (params.itemsView === "notLoaded") return { data: [] };
      if (params.cursor) {
        entered.resolve();
        await release.promise;
      }
      return {
        data: [{ id: "legacy", status: "completed", items: [{ id: "before", type: "agentMessage", text: "Legacy" }] }],
        nextCursor: params.cursor ? null : "older",
      };
    },
  });
  const first = await history.read({ threadId: "A", limit: 1 });
  const cursor = first.history.nextCursor;
  expect(cursor).toBeTruthy();
  const old = history.read({ threadId: "A", limit: 1, cursor });
  void old.catch(() => {});
  try {
    await entered.promise;
    legacy = false;
    const current = await history.read({ threadId: "A", limit: 1 });
    expect(current.history.turns[0]?.id).toBe("native");
  } finally {
    release.resolve();
  }
  await expect(old).rejects.toThrow("History cursor expired");
  legacy = true;
  await history.read({ threadId: "A", limit: 1 });
  await expect(history.read({ threadId: "A", limit: 1, cursor })).rejects.toThrow("History cursor expired");
});

test("manual history pagination drops a response after the current cursor changes", async () => {
  const state = { active: { id: "A", history: { nextCursor: "older" }, turns: [] } };
  const old = state.active;
  const request = Promise.withResolvers();
  let requests = 0;
  const loaded = assembleHistory({
    transportPort: {
      rpc: async () => {
        requests++;
        return request.promise;
      },
    },
    selection: { current: 1, isCurrent: (generation) => generation === 1 },
    state,
    sessions: {
      replaceActive: () => {
        throw Error("A superseded page reached active history");
      },
    },
  });
  const pending = loaded.loadEarlierConversation(old);
  state.active = { ...old, history: { nextCursor: "new-source" } };
  request.resolve({ thread: { id: "A" }, history: { turns: [], nextCursor: null } });
  expect(await pending).toBeUndefined();
  expect(state.active.history.nextCursor).toBe("new-source");
  state.active = { ...old, history: { nextCursor: null } };
  expect(await loaded.loadEarlierConversation(old)).toBeUndefined();
  expect(requests).toBe(1);
});

import { presentSessionResult } from "../../src/server/bridge/shared-session-routes.js";
import { historyRefreshDelay } from "../../src/client/application/active-conversation-sync.js";

test("browser history trims generated previews and only compacts unchanged native windows", () => {
  const preview =
    "User text<panda_attachment_workspace>\nPandaForce application context: internal only\n</panda_attachment_workspace>";
  const thread = { id: "a", preview, path: "/internal", status: { type: "idle" }, tokenUsage: { total: 42 } };
  const history = {
    nativePages: true,
    mode: "delta",
    preserveOlderPages: true,
    revision: "latest",
    turns: [],
    removedItemIds: [],
    nextCursor: "cursor",
  };
  const params = { compact: true, threadId: "a", revision: "latest" };
  const present = (overrides = {}, query = {}) =>
    presentSessionResult(
      "host/thread/history",
      { ...params, ...query },
      { thread, history: { ...history, ...overrides } },
    );
  expect(present()).toEqual({
    thread: { id: "a", status: thread.status, tokenUsage: thread.tokenUsage },
    history: {
      nativePages: true,
      mode: "delta",
      unchanged: true,
      revision: "latest",
      preserveOlderPages: true,
      turns: [],
      totalItems: undefined,
    },
  });
  for (const item of [
    present({ turns: [{}] }),
    present({ questionTurns: [{}] }),
    present({ removedItemIds: ["x"] }),
    present({ mode: "snapshot" }),
    present({ nativePages: false }),
    present({}, { cursor: "page" }),
    present({}, { revision: "older" }),
    present({}, { compact: false }),
  ]) {
    expect(item).toMatchObject({ thread: { preview: "User text" }, history: { nextCursor: "cursor" } });
  }
  expect(presentSessionResult("thread/list", {}, { data: [thread] })).toMatchObject({
    data: [{ preview: "User text" }],
  });
  expect(thread.preview).toBe(preview);
});
test("idle history backs off and live push uses a slower fallback than polling alone", () => {
  expect(historyRefreshDelay(false, false, true, false)).toBe(60000);
  expect(historyRefreshDelay(false, false, false, false)).toBe(30000);
  expect(historyRefreshDelay(true, false, false, true)).toBeGreaterThan(historyRefreshDelay(true, false, false, false));
  expect(historyRefreshDelay(true, true, false, true)).toBeLessThan(2000);
  expect(historyRefreshDelay(true, true, false, false)).toBeLessThan(2000);
});

test("concurrent recovery shares one history retry and does not cache subsequent reads", async () => {
  const calls: string[] = [];
  const history = assembleHistory({
    selection: { current: 1, isCurrent: (n) => n === 1 },
    transportPort: {
      rpc: async (method) => {
        calls.push(method);
        if (calls.length === 1) throw Object.assign(Error("timeout"), { code: "bridge_timeout" });
        return { thread: { id: "A" }, history: { mode: "snapshot", turns: [] } };
      },
    },
  });
  const result = await Promise.all([history.readConversation("A"), history.readConversation("A")]);
  expect(result.map((r) => r.id)).toEqual(["A", "A"]);
  expect(calls).toEqual(["host/thread/history", "host/thread/history"]);
  await history.readConversation("A");
  expect(calls.length).toBe(3);
});

test("history timeout cannot retry or surface an error on a different conversation", async () => {
  const gate = Promise.withResolvers();
  let requests = 0;
  const selection = { current: 1, isCurrent: (n) => n === selection.current };
  const notices: string[] = [];
  const history = assembleHistory({
    selection,
    state: { active: { id: "A", turns: [{ id: "a" }] } },
    $: () => null,
    noticesPort: { toast: (s) => notices.push(s), addPersistentError: (s) => notices.push(s) },
    transportPort: {
      rpc: async () => {
        requests++;
        await gate.promise;
        throw Object.assign(Error("timeout"), { code: "bridge_timeout" });
      },
    },
  });
  const pending = history.resyncActiveConversation();
  selection.current++;
  gate.resolve();
  expect(await pending).toBe(false);
  expect(requests).toBe(1);
  expect(notices).toEqual([]);
});

test("a sustained history timeout leaves existing messages readable without a persistent task error", async () => {
  let requests = 0;
  const notices: string[] = [];
  const history = assembleHistory({
    selection: { current: 1, isCurrent: () => true },
    state: { active: { id: "A", turns: [{ id: "a" }] } },
    $: () => null,
    t: (id) => id,
    noticesPort: { toast: (s) => notices.push(s), addPersistentError: () => notices.push("persistent") },
    transportPort: {
      rpc: async () => {
        requests++;
        throw Object.assign(Error("timeout"), { code: "bridge_timeout" });
      },
    },
  });
  expect(await history.resyncActiveConversation()).toBe(false);
  expect(requests).toBe(2);
  expect(notices).toEqual(["errors.couldNotRefreshConversation"]);
});
