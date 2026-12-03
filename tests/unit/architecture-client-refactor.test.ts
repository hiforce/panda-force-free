import { afterEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { sidebarSessionGroups } from "../../src/client/sidebar/groups.js";
import { createSessionModelCache } from "../../src/client/session-controls/model-cache.js";
import { createSessionModelPreferences } from "../../src/client/session-controls/model-preferences.js";
import { createStateDomains } from "../../src/client/application/state-domains.js";
import { assembleDelivery, createInputDeliveryEvents } from "../../src/client/application/delivery.js";
import { createSessionDeletion } from "../../src/client/application/workspace-services.js";
import { requireElement } from "../../src/client/core/dom.js";
import { createLatestRequestGate } from "../../src/client/core/request-generation.js";
import { createModelCatalogLoader } from "../../src/client/session-controls/model-loader.js";
import { createApprovals } from "../../src/client/conversation-interactions/approvals.js";
import { captureRenderFocus, restoreRenderFocus } from "../../src/client/ui/render-focus.js";
import { GadgetMounts } from "../../src/client/gadget/mounts.js";
import { ClientGadgetRegistry, type GadgetContext } from "../../src/client/gadget/contracts.js";
import type { GadgetInstance, GadgetManifest } from "../../src/shared/gadget/contracts.js";
import { publicationFormatCapabilities } from "../../src/shared/publishing/format-capabilities.js";
import type { Translate } from "../../src/shared/i18n/messages.js";
import { readFilePreview } from "../../src/client/file-preview/source.js";
import { bindPermissionConfirmation } from "../../src/client/session-controls/permission-confirmation.js";
import {
  chooseSessionPermission,
  normalizeSessionPermission,
  turnPermissionPolicy,
} from "../../src/client/session-controls/permission-policy.js";

let dom: JSDOM | undefined;
const globals = ["document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "CSS"] as const;
const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
function documentFixture() {
  dom = new JSDOM('<body><main></main><aside><input id="outside"></aside></body>');
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === "CSS" ? { escape: (s: string) => s } : dom.window[key],
    });
  return document.querySelector("main")!;
}
afterEach(() => {
  dom?.window.close();
  dom = undefined;
  globals.forEach((key, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
});

test("sidebar preserves pinned, hidden, empty-project and paginated history behavior without mutating sessions", () => {
  const sessions = Array.from({ length: 13 }, (_, n) =>
    Object.freeze({ id: String(n), cwd: "alpha", name: "Task " + n, time: n }),
  );
  const options = {
    sessions,
    allSessions: sessions,
    projects: [
      { id: "alpha", name: "Alpha" },
      { id: "empty", name: "Empty" },
    ],
    query: "",
    hidden: { "project:alpha": false },
    pinnedSessions: new Set(["1"]),
    pinnedProjects: new Set<string>(),
    expansion: { "project:alpha": false },
    activeSession: "1",
    currentProject: "project:alpha",
    pageSize: 5,
    limits: new Map<string, number>(),
    projectKey: () => "project:alpha",
    projectName: (id: string) => id,
    title: (s: (typeof sessions)[number]) => s.name,
    activity: (s: (typeof sessions)[number]) => s.time,
    compare: (a: string, b: string) => a.localeCompare(b),
  };
  const hidden = sidebarSessionGroups(options);
  expect(hidden.map((g) => g.key)).toEqual(["__pinned__", "__tasks__", "project:empty"]);
  expect(hidden[0]!.visibleThreads.map((s) => s.id)).toEqual(["1"]);
  const shown = sidebarSessionGroups({ ...options, hidden: {} }).find((g) => g.key === "project:alpha")!;
  expect(shown.expanded).toBe(false);
  expect(shown.visibleThreads.map((s) => s.id)).toEqual(["12", "11", "10", "9", "8"]);
  expect(shown.hasMore).toBe(true);
  const search = sidebarSessionGroups({ ...options, hidden: {}, query: "project:alpha" }).find(
    (g) => g.key === "project:alpha",
  )!;
  expect(search.visibleThreads).toHaveLength(13);
  expect(search.expanded).toBe(true);
  expect(sessions.map((s) => s.id)).toEqual(Array.from({ length: 13 }, (_, n) => String(n)));
});

test("optional model preferences repair corrupt storage and treat prototype-like session IDs as data", () => {
  let value = "broken json";
  const cache = createSessionModelCache({
    get: () => value,
    set: (_key, next) => {
      value = next;
    },
  });
  expect(cache.read("session")).toBeNull();
  cache.write("__proto__", { model: "model-a", effort: "high" });
  expect(cache.read("__proto__")).toEqual({ model: "model-a", effort: "high" });
  expect(cache.read("constructor")).toBeNull();
  cache.write("session", { model: "model-b" });
  cache.clear("__proto__");
  expect(cache.read("__proto__")).toBeNull();
  expect(cache.read("session")).toEqual({ model: "model-b" });
});

test("only new-turn receipts can advance the dispatched session's model preferences", async () => {
  const local = new JSDOM("", { url: "https://model-preference.test" });
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: local.window.localStorage });
  try {
    const domains = createStateDomains({ active: { id: "original", turns: [] } });
    const { state, mutations } = domains.scope("models");
    const diagnostic = domains.scope("diagnostics", { testing: true });
    const scopes = new Map([
      ["original", "harness:runtime-a"],
      ["other", "harness:runtime-b"],
    ]);
    const activeScope = () => scopes.get(state.active?.id || "") || "codex";
    const preferences = createSessionModelPreferences({
      state,
      context: activeScope,
      writeSession: (id, value) => mutations.collection("sessionSettings").set(id, value),
    });
    const delivery = assembleDelivery({
      state: domains.scope("delivery").state,
      selection: createLatestRequestGate(),
      viewUpdates: { request() {}, attach() {} },
      $: requireElement,
    });
    let seenInQueue = 0;
    const events = createInputDeliveryEvents(
      {
        refreshMessageQueue: async () => {},
        settleQueuedMessage: () => {
          seenInQueue++;
        },
      },
      delivery,
    );
    const register = (clientId: string, model = "original-model", effort = "low") => {
      const confirm = preferences.captureReceipt(
        "original",
        { model, effort },
        (id) => scopes.get(id) || null,
      )("original");
      expect(confirm).not.toBeNull();
      delivery.trackTurnStart(clientId, "original", confirm);
    };
    const echo = (clientId: string | undefined, thread?: string) =>
      events.userItem({ id: "user", type: "userMessage", clientId }, "turn", thread);

    preferences.chooseModel("original-model", "low");
    register("start-1");
    diagnostic.mutations.set("active", { id: "other", turns: [] });
    preferences.chooseModel("different-model", "high");
    echo("start-1", "other");
    echo("start-1");
    echo(undefined, "original");
    echo("queue-1", "original");
    expect(state.sessionSettings.get("original")?.source).toBe("user");
    echo("start-1", "original");
    expect(state.sessionSettings.get("original")).toMatchObject({
      model: "original-model",
      effort: "low",
      runtimeContext: "harness:runtime-a",
      source: "remote",
    });
    expect(state.sessionSettings.get("other")).toMatchObject({
      model: "different-model",
      effort: "high",
      source: "user",
    });
    diagnostic.mutations.set("active", { id: "original", turns: [] });
    expect(preferences.readLocal()).toBeNull();

    preferences.chooseModel("edited-model", "medium");
    const edited = state.sessionSettings.get("original");
    delivery.settleTurnStart("start-1", "original");
    echo("start-1", "original");
    expect(state.sessionSettings.get("original")).toBe(edited);

    register("start-2", "edited-model", "medium");
    preferences.chooseModel("newer-model", "high");
    preferences.chooseModel("edited-model", "medium");
    const reselected = state.sessionSettings.get("original");
    delivery.settleTurnStart("start-2", "original");
    expect(state.sessionSettings.get("original")).toBe(reselected);
    expect(preferences.readLocal()).toEqual({ model: "edited-model", effort: "medium" });

    register("start-3", "edited-model", "medium");
    scopes.set("original", "harness:runtime-c");
    delivery.settleTurnStart("start-3", "original");
    expect(state.sessionSettings.get("original")).toBe(reselected);
    expect(preferences.readLocal()).toBeNull();

    scopes.set("original", "harness:runtime-a");
    register("start-4", "edited-model", "medium");
    delivery.settleTurnStart("start-4", "original", false);
    echo("start-4", "original");
    expect(state.sessionSettings.get("original")).toBe(reselected);
    expect(seenInQueue).toBe(7);

    register("start-5", "edited-model", "medium");
    delivery.trackTurnStart("start-6", "original", null);
    delivery.settleTurnStart("start-5", "original");
    delivery.settleTurnStart("start-6", "original");
    expect(state.sessionSettings.get("original")).toBe(reselected);

    register("start-7", "edited-model", "medium");
    preferences.applyRemote("original", {
      runtimeContext: "harness:runtime-a",
      model: "edited-model",
      reasoningEffort: "medium",
    });
    expect(state.sessionSettings.get("original")).toBe(reselected);
    delivery.settleTurnStart("start-7", "original");
    expect(state.sessionSettings.get("original")).toMatchObject({ model: "edited-model", source: "remote" });
    expect(preferences.readLocal()).toBeNull();

    preferences.chooseModel("draft-model", "low");
    const deletion = createSessionDeletion({ rpc: async () => ({}) }, delivery);
    register("start-8", "draft-model");
    await deletion("original");
    const beforeDeleteEcho = state.sessionSettings.get("original");
    echo("start-8", "original");
    expect(state.sessionSettings.get("original")).toBe(beforeDeleteEcho);

    const draftChoice = { model: "original-model", effort: "low" };
    const scopeFor = (id: string) => scopes.get(id) || null;
    const pendingOriginal = preferences.captureReceipt("original", { model: "draft-model", effort: "low" }, scopeFor);
    scopes.set("original", "harness:runtime-c");
    expect(pendingOriginal("original")).toBeNull();
    scopes.set("original", "harness:runtime-a");

    preferences.chooseModel("no-effort-model", "high");
    const noEffortChoice = { model: "no-effort-model", effort: "" };
    expect(preferences.captureReceipt("original", noEffortChoice, scopeFor, ["high"])("original")).toBeNull();
    const confirmLegacy = preferences.captureReceipt("original", noEffortChoice, scopeFor, [])("original");
    expect(confirmLegacy).not.toBeNull();
    confirmLegacy?.();
    expect(state.sessionSettings.get("original")).toMatchObject({ ...noEffortChoice, source: "remote" });
    expect(preferences.readLocal()).toBeNull();

    diagnostic.mutations.set("active", null);
    const pendingNew = preferences.captureReceipt(undefined, draftChoice, scopeFor);
    preferences.chooseModel("different-model", "high");
    preferences.chooseModel(draftChoice.model, draftChoice.effort);
    scopes.set("newly-created", "harness:managed-codex");
    expect(pendingNew("newly-created")).toBeNull();

    const nextNew = preferences.captureReceipt(undefined, draftChoice, scopeFor);
    const confirmNew = nextNew("newly-created");
    expect(confirmNew).not.toBeNull();
    confirmNew?.();
    expect(state.sessionSettings.get("newly-created")).toMatchObject({
      model: draftChoice.model,
      effort: draftChoice.effort,
      runtimeContext: "harness:managed-codex",
    });
  } finally {
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    local.window.close();
  }
});

test("model catalog joins concurrent callers, reports one terminal failure and permits a later retry", async () => {
  const statuses: string[] = [],
    failures: unknown[] = [],
    accepted: unknown[] = [];
  let calls = 0,
    fail = true;
  const load = createModelCatalogLoader({
    request: async () => {
      calls++;
      await Bun.sleep(1);
      if (fail) throw new Error("offline");
      return { type: "rpc/result", result: { data: [{ id: "model-a", model: "model-a", displayName: "Model A" }] } };
    },
    setStatus: (s: string) => statuses.push(s),
    changed: () => {},
    accept: (m: unknown) => accepted.push(m),
    failed: (e: unknown) => failures.push(e),
  });
  const first = load({ attempts: 2, retryDelayMs: 1 });
  expect(load()).toBe(first);
  expect(await first).toBe(false);
  expect(calls).toBe(2);
  expect(failures).toHaveLength(1);
  expect(statuses).toEqual(["loading", "error"]);
  fail = false;
  expect(await load({ attempts: 1 })).toBe(true);
  expect(accepted).toHaveLength(1);
});

test("model catalog does not retry the previous runtime during a scope switch", async () => {
  const calls: string[] = [],
    accepted: unknown[] = [],
    failures: unknown[] = [];
  let scope = "codex";
  const load = createModelCatalogLoader({
    context: () => scope,
    request: async () => {
      calls.push(scope);
      if (scope === "codex") throw new Error("offline");
      return { type: "rpc/result", result: { data: [{ model: "grok" }] } };
    },
    setStatus: () => {},
    changed: () => {},
    accept: (models) => accepted.push(models),
    failed: (error) => failures.push(error),
  });
  const previous = load({ attempts: 2, retryDelayMs: 1 });
  await Promise.resolve();
  scope = "grok";
  expect(await load({ attempts: 1 })).toBe(true);
  expect(await previous).toBe(false);
  expect(calls).toEqual(["codex", "grok"]);
  expect(accepted).toEqual([[{ model: "grok" }]]);
  expect(failures).toEqual([]);
});

test("model catalog identifies its own deadline and preserves native failures", async () => {
  const failures: unknown[] = [];
  let mode = "timeout";
  const load = createModelCatalogLoader({
    request: async (signal: AbortSignal) => {
      if (mode === "timeout")
        return new Promise((_, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("signal is aborted without reason", "AbortError")),
            { once: true },
          ),
        );
      if (mode === "native") throw new Error("Provider declined the request");
      return { type: "rpc/result", result: { data: [{ id: "model-a", model: "model-a" }] } };
    },
    setStatus: () => {},
    changed: () => {},
    accept: () => {},
    failed: (error: unknown) => failures.push(error),
  });
  expect(await load({ attempts: 1, timeoutMs: 5 })).toBe(false);
  expect(failures[0]).toMatchObject({ code: "model_catalog_timeout" });
  expect((failures[0] as Error).cause).toBeInstanceOf(DOMException);
  mode = "native";
  expect(await load({ attempts: 1 })).toBe(false);
  expect((failures[1] as Error).message).toBe("Provider declined the request");
  mode = "ready";
  expect(await load({ attempts: 1 })).toBe(true);
  expect(failures).toHaveLength(2);
});

test("render focus keeps complete selections, ignores external focus and supports non-text controls", () => {
  const root = documentFixture();
  root.innerHTML = '<textarea id="draft">A complete draft</textarea><input id="count" type="number" value="4">';
  const input = root.querySelector("textarea")!;
  input.focus();
  input.setSelectionRange(2, 10, "backward");
  const snapshot = captureRenderFocus(root);
  root.replaceChildren(...Array.from(root.childNodes, (node) => node.cloneNode(true)));
  restoreRenderFocus(root, snapshot);
  const replacement = root.querySelector("textarea")!;
  expect(document.activeElement).toBe(replacement);
  expect([replacement.selectionStart, replacement.selectionEnd, replacement.selectionDirection]).toEqual([
    2,
    10,
    "backward",
  ]);
  (document.querySelector("#outside") as HTMLElement).focus();
  expect(captureRenderFocus(root)).toBeNull();
  const count = root.querySelector<HTMLInputElement>("#count")!;
  count.focus();
  const numeric = captureRenderFocus(root);
  expect(numeric?.selection).toBeNull();
  root.replaceChildren(...Array.from(root.childNodes, (node) => node.cloneNode(true)));
  expect(() => restoreRenderFocus(root, numeric)).not.toThrow();
});

test("gadget lifecycle cancels pending mounts, scopes capabilities and disposes once across config changes", async () => {
  const root = documentFixture(),
    registry = new ClientGadgetRegistry();
  const names = { en: "Test", "zh-CN": "测试", "zh-HK": "測試", "zh-TW": "測試" };
  const manifest: GadgetManifest = {
    id: "system.test",
    apiVersion: 1,
    version: "1",
    configVersion: 1,
    title: names,
    description: names,
    icon: "test",
    singleton: false,
    source: "system",
    layout: { w: 1, h: 1, minW: 1, minH: 1 },
    config: {},
    permissions: [],
    services: [],
    actions: [],
    clientCapabilities: ["allowed"],
    minRefreshSeconds: 0,
  };
  const instance: GadgetInstance = {
    id: "test",
    gadget: manifest.id,
    configVersion: 1,
    config: {},
    title: "Test",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    visible: { desktop: true, mobile: true },
  };
  const contexts: GadgetContext[] = [],
    navigated: string[] = [],
    failures: string[] = [];
  let disposed = 0;
  registry.register(manifest, {
    mount: () => ({
      update: (context) => {
        contexts.push(context);
      },
      dispose: () => {
        disposed++;
      },
    }),
  });
  let resolveFrontend!: (value: string) => void;
  const mounts = new GadgetMounts({
    registry,
    t: ((s: string) => s) as Translate,
    locale: () => "en",
    api: {
      frontend: () =>
        new Promise<string>((resolve) => {
          resolveFrontend = resolve;
        }),
      invoke: async () => ({ navigate: "//untrusted.invalid" }),
    },
    budget: { read: (_key, _seconds, _signal, work) => work() },
    events: { publish: () => true, subscribe: () => {} },
    capabilities: new Map([
      ["allowed", { safe: true }],
      ["secret", {}],
    ]),
    navigate: (p) => navigated.push(p),
    notice: () => {},
    code: () => "unavailable",
    failure: (id) => failures.push(id),
  });
  root.append(mounts.ensure(instance.id).element);
  mounts.update(instance, manifest);
  await Bun.sleep(0);
  const context = contexts[0]!;
  expect(context.capability("allowed")).toEqual({ safe: true });
  expect(() => context.capability("secret")).toThrow();
  await context.action("open");
  expect(navigated).toEqual([]);
  mounts.update({ ...instance, config: { changed: true } }, manifest);
  await Bun.sleep(0);
  expect(context.signal.aborted).toBe(true);
  expect(disposed).toBe(1);
  mounts.clear();
  mounts.clear();
  expect(disposed).toBe(2);
  const missing = { ...instance, id: "lazy", gadget: "extension.lazy" };
  root.append(mounts.ensure(missing.id).element);
  mounts.update(missing, { ...manifest, id: missing.gadget, frontend: true });
  mounts.remove(missing.id);
  resolveFrontend("ignored");
  await Bun.sleep(0);
  expect(root.children).toHaveLength(0);
  expect(failures).toEqual([]);
});

test("shared publication capabilities keep Post, Thread, Article and HTML distinct", () => {
  expect(publicationFormatCapabilities("x-thread")?.composition).toBe("thread");
  expect(publicationFormatCapabilities("x-thread")?.delivery).toBe("post");
  expect(publicationFormatCapabilities("x-article")?.rich.inlineStyles.strong).toBe(true);
  expect(publicationFormatCapabilities("x-article")?.rich.inlineStyles.underline).toBe(false);
  expect(publicationFormatCapabilities("wechat")?.representation).toBe("html");
  expect(publicationFormatCapabilities("__proto__")).toBeNull();
  expect(publicationFormatCapabilities("unknown")).toBeNull();
});

test("approval refresh does not restore an approval resolved by the event stream", async () => {
  const view = documentFixture();
  view.id = "conversation";
  const originalFetch = globalThis.fetch;
  let snapshot = Promise.withResolvers<Response>();
  const request = {
    id: "request-1",
    method: "item/commandExecution/requestApproval",
    params: { threadId: "session-1" },
  };
  const state = { requestCards: new Map(), active: { id: "session-1" }, threads: [] };
  let render = false;
  const closeMenu = { close() {}, closeFor() {} };
  const controller = createApprovals({
    presentation: {
      i18n: undefined,
      $: () => view,
      t: ((key: string) => key) as Translate,
      escapeHtml: (value: string) => value,
      shortPath: (value: string) => value,
    },
    state,
    approvalMenuController: closeMenu,
    respondToEngine: async () => {},
    addPersistentError() {},
    timeline: {
      belongsToActiveThread: () => render,
      ensureTurnTimeline: () => view,
      ensureActivity: () => view,
      setApprovalWaiting() {},
      scrollBottom() {},
    },
    review: { diffForTurn: () => null, openReviewPanel() {} },
    mutations: { collection: () => state.requestCards },
  });
  try {
    globalThis.fetch = (() => snapshot.promise) as typeof fetch;
    await controller.onServerRequest(request);
    expect(controller.hasPendingApproval("session-1")).toBe(true);
    const refresh = controller.refreshPendingApprovals();
    controller.resolveServerRequest(request.id);
    snapshot.resolve(Response.json({ requests: [request] }));
    await refresh;
    expect(controller.hasPendingApproval("session-1")).toBe(false);

    snapshot = Promise.withResolvers<Response>();
    await controller.onServerRequest(request);
    const stale = controller.refreshPendingApprovals();
    expect(controller.refreshPendingApprovals()).toBe(stale);
    controller.clearApprovals();
    snapshot.resolve(Response.json({ requests: [request] }));
    await stale;
    expect(controller.hasPendingApproval("session-1")).toBe(false);

    snapshot = Promise.withResolvers<Response>();
    await controller.onServerRequest(request);
    const empty = controller.refreshPendingApprovals();
    render = true;
    controller.restorePendingApprovals();
    expect(state.requestCards.has(request.id)).toBe(true);
    snapshot.resolve(Response.json({ requests: [] }));
    await empty;
    expect(controller.hasPendingApproval("session-1")).toBe(false);
    expect(state.requestCards.has(request.id)).toBe(false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("aborting a file preview unblocks a stalled download and releases its reader", async () => {
  const started = Promise.withResolvers<void>();
  const upstream = Promise.withResolvers<void>();
  const originalFetch = globalThis.fetch;
  let cancelled = 0;
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>(
        {
          pull() {
            started.resolve();
            return upstream.promise;
          },
          cancel() {
            cancelled++;
            return upstream.promise;
          },
        },
        { highWaterMark: 0 },
      ),
    )) as typeof fetch;
  const controller = new AbortController();
  const reason = new Error("preview closed");
  try {
    const pending = readFilePreview("http://fixture.test/file", "file.txt", controller.signal).catch(
      (error: unknown) => error,
    );
    await started.promise;
    controller.abort(reason);
    expect(await Promise.race([pending, Bun.sleep(125).then(() => null)])).toBe(reason);
    expect(cancelled).toBe(1);
  } finally {
    upstream.resolve();
    globalThis.fetch = originalFetch;
  }
});

test("permission policy accepts only available modes and exact managed profile IDs", () => {
  const capabilities = {
    autoReview: false,
    fullAccess: false,
    profiles: [
      { id: "common.askForApproval", allowed: true },
      { id: "managed-blocked", allowed: false },
    ],
  };
  for (const mode of ["constructor", "__proto__", "guardian-approvals", "full-access", "profile:managed-blocked"]) {
    const selected = normalizeSessionPermission(chooseSessionPermission(mode, capabilities));
    expect(selected.mode).toBe("default");
    expect(turnPermissionPolicy(selected, "/workspace")).toMatchObject({
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "workspaceWrite", writableRoots: ["/workspace"] },
    });
  }
  const profile = normalizeSessionPermission(chooseSessionPermission("profile:common.askForApproval", capabilities));
  expect(profile.kind).toBe("profile");
  expect(turnPermissionPolicy(profile, "/workspace")).toEqual({
    permissions: "common.askForApproval",
    approvalPolicy: null,
    approvalsReviewer: null,
  });
});

test("a queued native close does not cancel the reopened permission confirmation", () => {
  const root = documentFixture();
  const dialog = root.ownerDocument.createElement("dialog");
  const button = root.ownerDocument.createElement("button");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  let applied = 0;
  let closed = 0;
  const confirm = bindPermissionConfirmation(dialog, button, () => {
    closed++;
  });
  confirm(() => {
    applied += 10;
  });
  dialog.close();
  confirm(() => {
    applied++;
  });
  dialog.dispatchEvent(new root.ownerDocument.defaultView!.Event("close"));
  button.click();
  button.click();
  expect(applied).toBe(1);
  expect(closed).toBe(0);
  dialog.dispatchEvent(new root.ownerDocument.defaultView!.Event("close"));
  expect(closed).toBe(1);
});
