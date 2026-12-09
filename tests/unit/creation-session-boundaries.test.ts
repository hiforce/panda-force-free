import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { CreationSessionCommands } from "../../src/client/creation/session-commands.js";
import { CreationSessionOutput } from "../../src/client/creation/session-output.js";
import { CreationSessionPresenter } from "../../src/client/creation/session-presenter.js";
import { creationRoundItems } from "../../src/client/creation/session-projection.js";
import { CreationSessionReader } from "../../src/client/creation/session-reader.js";
import { CreationSessionState } from "../../src/client/creation/session-state.js";
import { creationApiFor } from "../../src/client/creation/api.js";
import type { CreationConversationPage, CreationTaskDetail } from "../../src/shared/creation/contracts.js";
import type { Translate } from "../../src/shared/i18n/messages.js";
const task = (): CreationTaskDetail => ({
  id: "round",
  projectId: "personal",
  state: "running",
  generation: 1,
  prompt: "Request",
  model: "fixture",
  cancelRequested: false,
  artifact: null,
  failure: null,
  question: null,
  createdAt: 1000,
  updatedAt: 2000,
  progress: [],
  clarifications: [],
});
const t: Translate = (id) => id;

test("conversation projection preserves ordering, stable identities, delivery status and private answers", () => {
  const round = task();
  round.progress = [{ id: "stream", at: 1500, stage: "message", text: "Streaming", streaming: true, generation: 1 }];
  round.messages = [
    {
      id: "update",
      text: "Continue",
      state: "uncertain",
      createdAt: 1400,
      updatedAt: 1400,
      selections: [],
      attachments: [],
    },
  ];
  round.clarifications = [
    {
      askedAt: 1600,
      answeredAt: 1700,
      questions: [{ id: "secret", header: "Secret", question: "Password?", isSecret: true }],
      answers: { secret: { answers: ["DO_NOT_DISCLOSE"] } },
    },
  ];
  const first = creationRoundItems(round, t),
    second = creationRoundItems(round, t);
  expect(second).toEqual(first);
  expect(first.request.id).toBe("creation-round-request");
  expect(first.entries.map((e) => e.at)).toEqual([1400, 1500, 1600, 1700]);
  expect(first.entries[0]!.item.delivery).toBe("unconfirmed");
  expect(first.entries[1]!.item.status).toBe("inProgress");
  expect(JSON.stringify(first)).not.toContain("DO_NOT_DISCLOSE");
  round.state = "succeeded";
  expect(creationRoundItems(round, t).entries[1]!.item.status).toBe("completed");
});

for (const transition of ["route", "goal"] as const)
  test(`a late creation read cannot replace a newer ${transition}`, async () => {
    const state = new CreationSessionState();
    state.route = { id: "round", scope: "personal", key: "creation:personal:round" };
    let complete!: (value: { task: CreationTaskDetail }) => void,
      reads = 0,
      paints = 0,
      caches = 0;
    const pending = new Promise<{ task: CreationTaskDetail }>((resolve) => (complete = resolve));
    const api = {
      ...creationApiFor("personal"),
      rounds: async () => ({
        ids: ["round"],
        latestTaskId: "round",
        creation: { id: "round", prompt: "Request", createdAt: 1000, rounds: 1 },
        nextCursor: null,
      }),
      detail: () => {
        reads++;
        return pending;
      },
    };
    const reader = new CreationSessionReader(state, {
      api: () => api,
      present: () => paints++,
      cache: () => caches++,
      paintEarlier: () => {},
      hidden: () => false,
      failed: (error) => {
        throw error;
      },
    });
    const reading = reader.refresh();
    await Promise.resolve();
    const joined = reader.refresh();
    expect(joined).toBe(reading);
    expect(reads).toBe(1);
    if (transition === "route") state.epoch++;
    else state.goalRevision++;
    complete({ task: task() });
    await Promise.all([reading, joined]);
    expect(paints).toBe(0);
    expect(caches).toBe(0);
    if (transition === "route") expect(state.timer).toBeUndefined();
    clearTimeout(state.timer);
  });

for (const operation of ["refresh", "loadEarlier"] as const)
  test(`a late creation page cannot change the active task during ${operation}`, async () => {
    const state = new CreationSessionState();
    state.route = { id: "round", scope: "personal", key: "creation:personal:round" };
    state.task = task();
    state.conversation.nextCursor = "older";
    let detailReads = 0;
    const page = Promise.withResolvers<CreationConversationPage>();
    const api = {
      ...creationApiFor("personal"),
      rounds: () => page.promise,
      async detail() {
        detailReads++;
        return { task: task() };
      },
    };
    const reader = new CreationSessionReader(state, {
      api: () => api,
      present: () => {
        throw new Error("Old page rendered");
      },
      cache: () => {
        throw new Error("Old page cached");
      },
      paintEarlier: () => {},
      failed: (error) => {
        throw error;
      },
      hidden: () => false,
    });
    const reading = reader[operation]();
    state.epoch++;
    state.historyController.abort();
    state.historyController = new AbortController();
    state.route = { id: "next", scope: "application", key: "creation:application:next" };
    state.task = {
      ...task(),
      id: "next",
      creation: { id: "next", prompt: "Next task", createdAt: 2000, rounds: 1 },
    };
    state.historyCheckedAt = 1234;
    page.resolve({
      ids: ["round"],
      latestTaskId: "round",
      creation: { id: "round", prompt: "Old task", createdAt: 1000, rounds: 1 },
      nextCursor: null,
    });
    await reading;
    expect(state.historyCheckedAt).toBe(1234);
    expect(state.task.creation?.id).toBe("next");
    expect(detailReads).toBe(0);
    expect(state.timer).toBeUndefined();
  });

test("a restored snapshot cannot admit a submission until the current round has been read", async () => {
  const state = new CreationSessionState();
  state.route = { id: "round", scope: "personal", key: "creation:personal:round" };
  state.task = task();
  const admitted = Promise.withResolvers<{ task: CreationTaskDetail }>();
  const history = Promise.withResolvers<{ task: CreationTaskDetail }>();
  const newest = { ...task(), id: "current", model: "selected" };
  const reads: string[] = [];
  const api = {
    ...creationApiFor("personal"),
    rounds: async () => ({
      ids: [newest.id, "round"],
      latestTaskId: newest.id,
      creation: { id: "round", prompt: "Request", createdAt: 1000, rounds: 2 },
      nextCursor: null,
    }),
    detail(id: string) {
      reads.push(id);
      return id === newest.id ? admitted.promise : history.promise;
    },
  };
  const reader = new CreationSessionReader(state, {
    api: () => api,
    present: (fresh) => {
      state.task = fresh;
    },
    cache: () => {},
    paintEarlier: () => {},
    hidden: () => false,
    failed: (error) => {
      throw error;
    },
  });
  const reading = reader.refresh();
  const selecting = reader.taskForSubmission();
  expect(await Promise.race([selecting, Promise.resolve("held")])).toBe("held");
  admitted.resolve({ task: newest });
  try {
    const selected = await Promise.race([selecting, Bun.sleep(200).then(() => undefined)]);
    expect(selected?.model).toBe(newest.model);
    expect(reads).toEqual([newest.id, "round"]);
  } finally {
    history.resolve({ task: task() });
    await reading;
    clearTimeout(state.timer);
  }
});

test("a confirmed receipt clears the original pending command after returning to its route", async () => {
  const state = new CreationSessionState();
  const route = { id: "", scope: "personal", key: "creation:personal:new" } as const;
  const pending = { id: "request", request: { prompt: "Original draft", selections: [], attachments: [] } };
  state.route = route;
  state.pending = pending;
  const receipt = Promise.withResolvers<{ task: CreationTaskDetail }>();
  let sends = 0;
  let accepted = 0;
  const api = {
    ...creationApiFor("personal"),
    submit: () => {
      sends++;
      return receipt.promise;
    },
  };
  const commands = new CreationSessionCommands(state, {
    t,
    api: () => api,
    controls: () => {
      throw new Error("A pending command must keep its original selection");
    },
    taskForSubmission: async () => undefined,
    defaultRuntime: () => undefined,
    creationPreferences: async () => ({ output: "document", media: undefined }),
    persist: () => {},
    preferenceKey: () => "creation-confirmation-fixture",
    refresh: async () => {},
    renderPending: () => {},
    navigate: () => {
      throw new Error("An old command cannot navigate a reopened route");
    },
    bridge: {
      accepted: () => {
        accepted++;
      },
      changed: () => {},
    },
  });
  const sending = commands.dispatchPending();
  state.epoch++;
  state.route = { id: "other", scope: "application", key: "creation:application:other" };
  state.pending = undefined;
  state.epoch++;
  state.route = route;
  state.pending = structuredClone(pending);
  await commands.dispatchPending();
  receipt.resolve({ task: task() });
  await sending;
  expect(sends).toBe(1);
  expect(accepted).toBe(1);
  expect(state.pending).toBeUndefined();
});

test("creation output retains the exact saved personal asset version and honors unavailable documents", () => {
  const state = new CreationSessionState();
  const saved = task();
  saved.artifact = {
    kind: "image",
    projectId: "personal",
    assetId: "asset",
    version: "original-version",
    operationId: "operation",
    commit: "commit",
    title: "Image",
    source: { name: "original.png", digest: "hash", size: 100 },
  };
  state.task = { ...task(), id: "current", createdAt: 3000 };
  state.previous.set(saved.id, { task: saved, at: 1000 });
  const targets: string[] = [];
  const output = new CreationSessionOutput(state, {
    t,
    identity: "fixture",
    navigate: (target) => targets.push(target),
    unavailable: () => {
      throw new Error("Personal asset must open its own route");
    },
  });
  const address = "/create?view=works&category=image&asset=asset&assetVersion=original-version";
  output.openSelected();
  output.openRound(saved.id);
  state.task.documentStatus = "unavailable";
  output.openSelected();
  expect(targets).toEqual([address, address]);
});

test("a retry failure appears only in the creation session that sent it", async () => {
  const dom = new JSDOM("<div></div>");
  try {
    const status = dom.window.document.querySelector("div")!;
    const presenter = new CreationSessionPresenter({ preserve: (action) => action(), render: () => {} }, status, t);
    let reject!: (error: Error) => void;
    let current = true;
    let repaints = 0;
    const submit = () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      });
    const show = () =>
      presenter.renderRecovery({
        sending: false,
        submit,
        current: () => current,
        repaint: () => {
          repaints++;
        },
      });
    show();
    presenter.notice.querySelector("button")!.click();
    reject(new Error("request failed"));
    await Promise.resolve();
    expect(presenter.notice.textContent).toContain("creation.taskActionFailed");
    expect(repaints).toBe(1);
    show();
    presenter.notice.querySelector("button")!.click();
    current = false;
    presenter.resetNotice();
    presenter.showReadPhase("loading");
    reject(new Error("previous session failed"));
    await Promise.resolve();
    expect(presenter.notice.textContent).toBe("creation.detailLoading");
    expect(presenter.notice.dataset.phase).toBe("loading");
    expect(repaints).toBe(1);
  } finally {
    dom.window.close();
  }
});

test("starting a fresh creation cannot discard a pending submission or a task draft", () => {
  const state = new CreationSessionState();
  expect(state.freshDraftKey()).toBeUndefined();
  state.route = { id: "", scope: "personal", key: "creation:personal:new" };
  expect(state.freshDraftKey()).toBe(state.route.key);
  state.sending.add(state.route.key);
  expect(state.freshDraftKey()).toBeUndefined();
  state.sending.clear();
  state.pending = { id: "fixture", request: { prompt: "Retain uncertain request" } };
  expect(state.freshDraftKey()).toBeUndefined();
  state.pending = undefined;
  state.route = { id: "task", scope: "personal", key: "creation:personal:task" };
  expect(state.freshDraftKey()).toBeUndefined();
});
