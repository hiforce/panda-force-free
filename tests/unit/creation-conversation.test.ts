import { CreationHistoryControl } from "../../src/client/creation/history-control.js";
import { test, expect } from "bun:test";
import { CreationConversationHistory } from "../../src/client/creation/activity-conversation.js";
import { aggregateCreationActivity } from "../../src/client/creation/activity-model.js";
import { storage, STORAGE_KEYS } from "../../src/client/core/storage.js";
import {
  readCreationSessionSnapshot,
  revokeCreationSnapshot,
  readableActivity,
  removeCreationActivitySnapshot,
  removeCreationSessionSnapshot,
  storeCreationSessionSnapshot,
} from "../../src/client/creation/session-snapshots.js";
import type { CreationTaskDetail, CreationConversationPage } from "../../src/shared/creation/contracts.js";
const round = (index: number): CreationTaskDetail => ({
  id: "round-" + index,
  projectId: "personal",
  state: "succeeded",
  generation: 1,
  prompt: "Request " + index,
  model: "fixture",
  cancelRequested: false,
  artifact: null,
  failure: null,
  question: null,
  createdAt: index,
  updatedAt: index,
  progress: [],
  clarifications: [],
  ...(index ? { previousTaskId: "round-" + (index - 1) } : {}),
});
const page = (offset = 0): CreationConversationPage => ({
  creation: { id: "round-0", prompt: "Initial creation", createdAt: 0, rounds: 55 },
  latestTaskId: "round-54",
  ids: Array.from({ length: Math.min(10, 55 - offset) }, (_, i) => "round-" + (54 - offset - i)),
  nextCursor: offset + 10 < 55 ? String(offset + 10) : null,
});
test("one creation loads every earlier page with four bounded reads and reuses completed rounds", async () => {
  const history = new CreationConversationHistory(),
    cache = new Map(),
    signal = new AbortController().signal,
    current = round(54);
  let reads = 0,
    active = 0,
    peak = 0;
  const read = async (id: string) => {
    reads++;
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 1));
    active--;
    return { task: round(Number(id.slice(6))) };
  };
  let rounds = await history.load(page(), read, cache, current, signal);
  expect(rounds.length).toBe(10);
  expect(reads).toBe(9);
  expect(peak).toBe(4);
  await history.load(page(), read, cache, current, signal);
  expect(reads).toBe(9);
  for (let offset = 10; offset < 55; offset += 10)
    rounds = await history.load(page(offset), read, cache, current, signal, true);
  expect(rounds.map((r) => r.id)).toEqual(Array.from({ length: 55 }, (_, i) => "round-" + i));
  expect(history.nextCursor).toBeNull();
  expect(reads).toBe(54);
  await history.load(page(), read, cache, current, signal);
  expect(history.nextCursor).toBeNull();
  expect(reads).toBe(54);
});
test("an interrupted page keeps its cursor and a cancelled workspace never accepts late private details", async () => {
  const history = new CreationConversationHistory(),
    cache = new Map(),
    controller = new AbortController();
  let resolve!: (value: { task: CreationTaskDetail }) => void;
  const read = () => new Promise<{ task: CreationTaskDetail }>((r) => (resolve = r));
  const value = history.load({ ...page(), ids: ["round-1"] }, read, cache, round(54), controller.signal);
  controller.abort();
  resolve({ task: round(1) });
  await expect(value).rejects.toThrow();
  expect(cache.size).toBe(0);
  expect(history.page).toBeNull();
});
test("activity coalesces legacy continuations across asset changes while scopes and new creations remain separate", () => {
  const first = round(0),
    next = round(1),
    other = { ...round(2), previousTaskId: undefined };
  const result = aggregateCreationActivity([
    { scope: "personal", task: first },
    { scope: "personal", task: next },
    { scope: "personal", task: other },
    { scope: "application", task: first },
  ]);
  expect(result).toHaveLength(3);
  expect(result.some((row) => row.scope === "personal" && row.task.id === first.id)).toBe(false);
  const active = { ...next, state: "running" as const },
    latest = { ...round(3), creation: { id: first.id, prompt: "Initial", createdAt: 0, rounds: 3 } };
  expect(
    aggregateCreationActivity([
      { scope: "personal", task: { ...active, creation: latest.creation } },
      { scope: "personal", task: latest },
    ])[0]!.task.id,
  ).toBe(active.id);
});

test("creation snapshots retain prior storage keys without keeping secret answers or crossing owner and scope", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  try {
    const route = { id: "round-54", scope: "personal", key: "creation:personal:round-54" } as const;
    const task = round(54);
    const answers = { context: { answers: ["public context"] }, token: { answers: ["private value"] } };
    task.clarifications.push({
      questions: [
        { id: "context", header: "Context", question: "Context?" },
        { id: "token", header: "Access", question: "Token?", isSecret: true },
      ],
      answers,
    });
    const conversation = new CreationConversationHistory().snapshot();
    storeCreationSessionSnapshot("owner", route, task, [task], conversation);
    const key = STORAGE_KEYS.creationSnapshotFor("owner", "conversation:" + route.key);
    const serialized = values.get(key)!;
    expect(serialized).not.toContain("private value");
    expect(task.clarifications[0]!.answers).toEqual(answers);
    const result = readCreationSessionSnapshot("owner", route);
    expect(result?.kind).toBe("conversation");
    expect(result?.task.clarifications[0]?.answers).toEqual({ context: answers.context });
    expect(result?.rounds[0]?.clarifications[0]?.answers).toEqual({ context: answers.context });
    expect(readCreationSessionSnapshot("another-owner", route)).toBeUndefined();

    const expired = JSON.parse(serialized);
    expired.at = Date.now() - 300001;
    values.set(key, JSON.stringify(expired));
    expect(readCreationSessionSnapshot("owner", route)).toBeUndefined();
    removeCreationSessionSnapshot("owner", route);
    expect(values.has(key)).toBe(false);

    const listKey = STORAGE_KEYS.creationSnapshotFor("owner", "list");
    storage.setSessionJson(listKey, { at: Date.now(), tasks: [{ task, scope: "application" }] });
    expect(readCreationSessionSnapshot("owner", route)).toBeUndefined();
    storage.setSessionJson(listKey, {
      at: Date.now(),
      tasks: [null, { task: { id: 1 }, scope: "personal" }, { task, scope: "personal" }],
    });
    expect(readCreationSessionSnapshot("owner", route)).toMatchObject({
      kind: "activity",
      task: { id: task.id, progress: [], clarifications: [] },
    });
    revokeCreationSnapshot("owner", route, task);
    const rows = [
      { task, scope: "personal" as const },
      { task, scope: "application" as const },
      { task: round(55), scope: "personal" as const },
    ];
    expect(readableActivity("owner", rows)).toEqual(rows.slice(1));
    expect(readableActivity("another-owner", rows)).toEqual(rows);
    storage.setSessionJson(listKey, { at: Date.now(), tasks: rows });
    expect(readCreationSessionSnapshot("owner", route)).toBeUndefined();
    storeCreationSessionSnapshot("owner", route, task, [task], conversation);
    expect(readableActivity("owner", rows)).toEqual(rows);
    removeCreationSessionSnapshot("owner", route);
    removeCreationActivitySnapshot("owner");
    expect(readCreationSessionSnapshot("owner", route)).toBeUndefined();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("history clearing resumes a valid legacy receipt and ignores malformed browser snapshots", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  let value: unknown;
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: () => JSON.stringify(value) },
  });
  try {
    const control = () =>
      new CreationHistoryControl(
        "test",
        () => {},
        () => {},
        () => 10,
      );
    value = { requests: [null] };
    expect(control().resuming).toBe(false);
    const id = "00000000-0000-4000-8000-000000000001";
    value = { requests: [{ id, scope: "personal", before: 12, done: true }] };
    expect(control().resuming).toBe(true);
    expect(control().notice).toBe("creation.clearHistoryUncertain");
    value = { requests: [{ id, scope: "personal", before: "12" }] };
    expect(control().resuming).toBe(false);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});
