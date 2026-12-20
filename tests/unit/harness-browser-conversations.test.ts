import { expect, test } from "bun:test";
import {
  conversationsPath,
  createHarnessSnapshotReads,
  foregroundSnapshots,
  type HarnessSnapshot,
} from "../../src/client/harness/api.js";
import { createHarnessObservation } from "../../src/client/harness/conversation-observation.js";
import { harnessPresentation } from "../../src/shared/harness/presentation.js";

function snapshot(revision: number, canSteer = false): HarnessSnapshot {
  return {
    conversation: {
      id: "fixture",
      projectId: null,
      cwd: "/sample",
      title: "Conversation",
      runtimeId: "fixture-runtime",
      revision,
      lastSeq: 0,
      activeRunId: "run",
      createdAt: 0,
      updatedAt: 0,
      archivedAt: null,
    },
    messages: [],
    permissions: [],
    run: null,
    runtime: null,
    canSteer,
    tokenUsage: { modelContextWindow: 2048 },
    cursor: "window-" + revision,
    history: { beforeBytes: 0, hasEarlier: false },
  };
}

test("snapshot reads preserve ordered live revisions, including capabilities that change within one revision", async () => {
  const requests: { path: string; receipt: PromiseWithResolvers<HarnessSnapshot> }[] = [];
  const reads = createHarnessSnapshotReads(
    <T>(path: string) => {
      const receipt = Promise.withResolvers<HarnessSnapshot>();
      requests.push({ path, receipt });
      return receipt.promise as Promise<T>;
    },
    (key) => key,
  );
  const first = reads.read("fixture");
  const second = reads.read("fixture");
  const ready = snapshot(4, true);
  requests[1]!.receipt.resolve(ready);
  await expect(second).resolves.toBe(ready);
  requests[0]!.receipt.resolve(snapshot(3));
  await expect(first).resolves.toBe(ready);

  const changed = snapshot(4);
  const same = reads.read("fixture");
  requests[2]!.receipt.resolve(changed);
  await expect(same).resolves.toBe(changed);
  expect(reads.get("fixture")).toBe(changed);

  const history = reads.read("fixture", "older/opaque");
  const earlier = snapshot(5, true);
  expect(requests[3]!.path).toBe(conversationsPath + "/fixture?cursor=older%2Fopaque");
  requests[3]!.receipt.resolve(earlier);
  await expect(history).resolves.toBe(earlier);
  expect(reads.get("fixture")).toBe(changed);

  const stale = reads.read("fixture");
  reads.forget("fixture");
  const lateReceipt = snapshot(9);
  requests[4]!.receipt.resolve(lateReceipt);
  await expect(stale).rejects.toMatchObject({ code: "notFound" });
  expect(reads.remember(lateReceipt)).toBe(lateReceipt);
  expect(reads.get("fixture")).toBeUndefined();
  await expect(reads.read("fixture")).rejects.toMatchObject({ code: "notFound" });
  expect(requests).toHaveLength(5);
});

test("old foreground failures do not contaminate the same conversation after reopening", async () => {
  const request = Promise.withResolvers<HarnessSnapshot>();
  let id = "fixture";
  const reports: unknown[] = [];
  const observation = createHarnessObservation({
    currentId: () => id,
    visible: () => true,
    read: () => request.promise,
    present: harnessPresentation,
    emit() {},
    sync() {},
    render() {},
    report: (error) => reports.push(error),
  });
  try {
    const waiting = observation.start();
    id = "different";
    observation.invalidate();
    id = "fixture";
    observation.invalidate();
    request.reject(new Error("Earlier request failed"));
    await waiting;
    expect(reports).toEqual([]);
  } finally {
    observation.dispose();
  }
});

test("temporary snapshot read failures do not become terminal notices and successful reads clear stale notices", async () => {
  let reads = 0;
  let recovery = 0;
  const reports: unknown[] = [];
  const failure = new Error("Temporary read unavailable");
  const observer = createHarnessObservation({
    currentId: () => "fixture",
    visible: () => true,
    read: async () => {
      if (++reads <= 2) throw failure;
      return snapshot(7);
    },
    present: harnessPresentation,
    emit() {},
    sync() {},
    render() {},
    report: (error) => reports.push(error),
    recovered: () => recovery++,
  });
  try {
    await observer.start();
    expect(reports).toEqual([]);
    await observer.start();
    expect(reports).toEqual([failure]);
    await observer.start();
    expect(recovery).toBe(1);
  } finally {
    observer.dispose();
  }
});

test("a foreground usage update can change active state without dropping the rest of the accepted batch", async () => {
  const data = snapshot(4);
  const messages: unknown[] = [];
  const observation = createHarnessObservation({
    currentId: () => data.conversation.id,
    visible: () => true,
    read: async () => data,
    present(value) {
      return {
        ...harnessPresentation(value),
        turns: [
          {
            id: "run",
            status: "inProgress",
            items: [{ id: "progress", type: "agentMessage", status: "inProgress" }],
          },
        ],
      };
    },
    emit(message) {
      messages.push(message);
      observation.invalidate();
    },
    sync: () => messages.push("sync"),
    render: () => messages.push("permissions"),
    report: (error) => {
      throw error;
    },
  });
  try {
    await observation.start();
    const recorded = messages.map((message) =>
      typeof message === "string" ? message : (message as { payload: { method: string } }).payload.method,
    );
    expect(recorded).toEqual([
      "thread/tokenUsage/updated",
      "thread/name/updated",
      "turn/started",
      "item/started",
      "sync",
      "permissions",
    ]);
  } finally {
    observation.dispose();
  }
});

test("Browser TimeoutError maps to a localized read failure and never replays an uncertain mutation", async () => {
  const { runtimeRequest } = await import("../../src/client/runtime-access/request.js");
  const t: import("../../src/shared/i18n/messages.js").Translate = (key) => key;
  const request = runtimeRequest(t);
  const saved = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = Object.assign(
      async () => {
        calls++;
        throw new DOMException("signal timed out", "TimeoutError");
      },
      { preconnect: saved.preconnect },
    );
    await expect(request(conversationsPath)).rejects.toMatchObject({
      message: "errors.engineRequestTimedOut",
      code: "timeout",
    });
    await expect(request(conversationsPath, "POST", {})).rejects.toMatchObject({
      message: "harness.errorDeliveryUncertain",
      deliveryUncertain: true,
    });
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = saved;
  }
});

test("detailed reasoning and delayed terminal receipts settle the same live placeholder", async () => {
  const { mergeConversationHistory } = await import("../../src/client/conversation-history/merge.js");
  const live = snapshot(1);
  live.run = {
    id: "run",
    runtimeId: "codex",
    model: null,
    effort: null,
    createdAt: 1000,
    updatedAt: 2000,
    status: "running",
    thinking: true,
  };
  const assistant = {
    id: "answer",
    role: "assistant",
    seq: 2,
    runId: "run",
    text: "",
    status: "running",
    attachments: [],
    createdAt: 1000,
    runtimeId: "codex",
    model: null,
  } as const;
  live.messages = [{ ...assistant, attachments: [] }];
  const initial = harnessPresentation(live);
  expect(initial.turns[0]!.items).toContainEqual(expect.objectContaining({ id: "run:thinking", status: "inProgress" }));
  const detail = {
    ...assistant,
    attachments: [],
    id: "detail",
    seq: 3,
    role: "tool" as const,
    activity: { kind: "reasoning" as const },
    status: "complete" as const,
  };
  for (const status of ["complete", "cancelled", "error"] as const) {
    const final = harnessPresentation({
      ...live,
      run: { ...live.run, status, thinking: false, updatedAt: 27929 },
      messages: [detail],
    });
    const merged = mergeConversationHistory(initial, {
      thread: final,
      history: { mode: "delta", turns: final.turns, nextCursor: null },
    });
    expect(merged.turns[0]).toMatchObject({ startedAt: 1, completedAt: 27.929 });
    expect(merged.turns[0]!.items.some((i) => i.status === "inProgress")).toBe(false);
  }
  const continued = harnessPresentation({
    ...live,
    run: { ...live.run, thinking: false },
    messages: [...live.messages, detail],
  });
  expect(continued.turns[0]!.items).toContainEqual(
    expect.objectContaining({ id: "run:thinking", status: "completed" }),
  );
  expect(continued.turns[0]!.completedAt).toBeUndefined();
});

test("managed observation shares foreground reads and resumes fast checks after a turn", async () => {
  let calls = 0,
    time = 0,
    active = false;
  const source = createHarnessSnapshotReads(
    async <T>() => {
      const value = snapshot(++calls);
      if (!active) value.conversation.activeRunId = null;
      return value as T;
    },
    (key) => key,
  );
  const page = foregroundSnapshots(
    source,
    () => new AbortController().signal,
    () => time,
  );
  const first = page.read("fixture");
  expect(page.read("fixture", true)).toBe(first);
  await first;
  for (time = 1000; time < 30000; time += 1000) await page.read("fixture", true);
  expect(calls).toBe(1);
  await page.read("fixture", true);
  expect(calls).toBe(2);
  active = true;
  page.invalidate("fixture");
  await page.read("fixture");
  await page.read("fixture", true);
  expect(calls).toBe(3);
  time += 1000;
  await page.read("fixture", true);
  expect(calls).toBe(4);
  source.forget("fixture");
  await expect(page.read("fixture")).rejects.toThrow();
});
