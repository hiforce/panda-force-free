import { expect, test } from "bun:test";
import { assembleQueue } from "../../src/client/application/queue.js";
import { createQueueRecovery } from "../../src/server/bridge/message-queue.js";

test("queue recovery skips active turns and coalesces concurrent recovery requests", async () => {
  const calls: any[] = [];
  let active = true;
  const recover = createQueueRecovery(async (method: string, params: any) => {
    calls.push({ method, params });
    if (method === "thread/read")
      return { thread: { turns: [{ id: "turn", status: active ? "inProgress" : "interrupted" }] } };
    if (method === "thread/queue/list") return { data: [{ id: "first" }, { id: "second" }] };
    if (method === "thread/queue/start") active = true;
    return {};
  });
  await recover("A");
  expect(calls.map((call) => call.method)).toEqual(["thread/read"]);
  calls.length = 0;
  active = false;
  await Promise.all([recover("A"), recover("A")]);
  expect(calls.map((call) => call.method)).toEqual([
    "thread/read",
    "thread/queue/list",
    "thread/queue/start",
    "thread/read",
  ]);
  expect(calls[2].params).toEqual({ threadId: "A", queuedSubmissionId: "first" });
});

test("a completion arriving during an active snapshot check is checked again", async () => {
  let release: (value: any) => void;
  let reads = 0,
    starts = 0;
  const recover = createQueueRecovery(async (method: string) => {
    if (method === "thread/read") {
      if (++reads === 1)
        return new Promise((resolve) => {
          release = resolve;
        });
      return { thread: { turns: [{ id: "turn", status: "completed" }] } };
    }
    if (method === "thread/queue/list") return { data: [{ id: "next" }] };
    starts++;
    return {};
  });
  const checking = recover("A");
  const completed = recover("A");
  release!({ thread: { turns: [{ id: "turn", status: "inProgress" }] } });
  await Promise.all([checking, completed]);
  expect(starts).toBe(1);
});

test("recovery does not retry a start after a lost acknowledgement", async () => {
  const calls: string[] = [],
    errors: unknown[] = [];
  const recover = createQueueRecovery(
    async (method: string) => {
      calls.push(method);
      if (method === "thread/read") return { thread: { turns: [] } };
      if (method === "thread/queue/list") return { data: [{ id: "first" }] };
      throw new Error("Codex request timed out");
    },
    (error) => {
      errors.push(error);
    },
  );
  await recover("A");
  expect(calls.filter((method) => method === "thread/queue/start")).toHaveLength(1);
  expect(errors).toHaveLength(1);
});

test("queue recovery requires a confirmed native snapshot and a nonempty submission ID", async () => {
  for (const [thread, first, expected] of [
    [{}, { id: "first" }, ["thread/read"]],
    [{ turns: [{ id: "turn", status: "unknown" }] }, { id: "first" }, ["thread/read"]],
    [{ status: { type: "unknown" }, turns: [] }, { id: "first" }, ["thread/read"]],
    [{ turns: [{ id: "turn", status: "completed" }] }, { id: "" }, ["thread/read", "thread/queue/list"]],
  ] as const) {
    const calls: string[] = [];
    const recover = createQueueRecovery(async (method) => {
      calls.push(method);
      return method === "thread/read" ? { thread } : { data: [first] };
    });
    await recover("A");
    expect(calls).toEqual(expected);
  }
});

test("a repeated queue cursor stops refresh without replacing the visible queue", async () => {
  const cursors: (string | undefined)[] = [];
  let renders = 0;
  const queue = assembleQueue({
    $: () => {
      renders++;
    },
    state: { active: { id: "thread" } },
    transportPort: {
      async rpc(method: string, params: { cursor?: string }) {
        expect(method).toBe("thread/queue/list");
        cursors.push(params.cursor);
        if (cursors.length > 2) throw Error("Queue attempted the stalled cursor again");
        return { data: [], nextCursor: "unchanged" };
      },
    },
  } as unknown as Parameters<typeof assembleQueue>[0]);
  await queue.refreshMessageQueue();
  expect(cursors).toEqual([undefined, "unchanged"]);
  expect(renders).toBe(0);
});
