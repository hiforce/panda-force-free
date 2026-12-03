import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { HarnessInteractionView } from "../../src/client/harness/permission-card.js";
import { HarnessPermissionPreferences } from "../../src/client/harness/permission-preferences.js";
import { HarnessTurnCommands } from "../../src/client/harness/turn-commands.js";
import type { HarnessPermissionMode } from "../../src/shared/harness/contracts.js";

test("permission acknowledgements and retries stay with the conversation that submitted them", async () => {
  const dom = new JSDOM('<div><section id="composer"></section></div>', { url: "https://app.example.test" });
  const bindings = { document: dom.window.document, window: dom.window, HTMLElement: dom.window.HTMLElement };
  const originals = Object.keys(bindings).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const [name, value] of Object.entries(bindings))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const reported = Promise.withResolvers<unknown>();
  const calls: string[] = [];
  const view = new HarnessInteractionView((id) => id, {
    recover: async () => {},
    respond(id) {
      calls.push(id);
      return id === "first" ? first.promise : second.promise;
    },
    report: (error) => reported.resolve(error),
  });
  const render = (id: string) =>
    view.render({
      conversation: { id, activeRunId: "run" },
      run: { id: "run", status: "running" },
      permissions: [{ id: "request", title: id, options: [{ id: "allow", name: "Allow", kind: "allow_once" }] }],
    });
  const card = () => document.querySelector<HTMLElement>("[data-harness-permission-card]")!;
  const action = () => card().querySelector<HTMLButtonElement>('[data-harness-option="allow"]')!;
  try {
    render("first");
    action().click();
    action().click();
    view.activate("second");
    expect(card()).toBeNull();
    render("second");
    action().click();
    expect(calls).toEqual(["first", "second"]);
    expect(card().getAttribute("aria-busy")).toBe("true");
    const failed = new Error("First receipt unavailable");
    first.reject(failed);
    expect(await reported.promise).toBe(failed);
    expect(card().getAttribute("aria-busy")).toBe("true");
    expect(action().disabled).toBe(true);
    view.activate(null);
    render("first");
    expect(card().textContent).toContain("first");
    expect(action().disabled).toBe(false);
  } finally {
    first.resolve();
    second.resolve();
    view.dispose();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
  }
});

test("permission preferences isolate drafts and pending saves by conversation and runtime", async () => {
  const view = { sessionId: "", model: "", effort: "", permission: "", models: [], permissions: [] };
  const runtime = (id: string) => ({
    id,
    kind: "claude-code" as const,
    capabilities: { permissionModes: ["ask", "plan"] satisfies HarnessPermissionMode[] },
  });
  const saved = Promise.withResolvers<void>();
  const calls: string[] = [];
  let changes = 0;
  let sessionId = "new:project-a";
  let runtimeId = "first";
  let id: string | null = null;
  const settings = new HarnessPermissionPreferences((key) => key, {
    capture: () => ({ id, sessionId, runtime: runtime(runtimeId), managed: true, conversation: undefined }),
    save: (target, mode) => {
      calls.push(`${target}:${mode}`);
      return saved.promise;
    },
    changed: () => {
      changes++;
    },
  });
  await settings.apply(sessionId, "plan");
  const started = settings.forNewConversation();
  runtimeId = "second";
  expect(settings.forNewConversation().mode()).toBe("ask");
  expect(started.mode()).toBe("plan");
  await settings.apply(sessionId, "plan");
  started.committed();
  expect(settings.forNewConversation().mode()).toBe("plan");
  runtimeId = "first";
  expect(settings.forNewConversation().mode()).toBe("ask");

  id = "first";
  sessionId = "harness:first";
  const pending = settings.apply(sessionId, "plan");
  expect(await settings.apply(sessionId, "plan")).toBe(true);
  expect(settings.controls(view).permissions.find(({ id }) => id === "plan")?.allowed).toBe(false);
  sessionId = "harness:second";
  id = "second";
  expect(settings.controls(view).permissions.find(({ id }) => id === "plan")?.allowed).toBe(true);
  await expect(settings.apply("harness:first", "plan")).rejects.toThrow("sessionview.sessionChanged");
  await expect(settings.apply(sessionId, "full-access")).rejects.toThrow("harness.errorCapabilityUnavailable");
  saved.reject(Error("write unavailable"));
  await expect(pending).rejects.toThrow("write unavailable");
  expect(calls).toEqual(["first:plan"]);
  expect(changes).toBe(3);
  sessionId = "harness:first";
  id = "first";
  expect(settings.controls(view).permissions.find(({ id }) => id === "plan")?.allowed).toBe(true);
});

test("Harness turn commands reuse retry identity and send steering through the scoped request", async () => {
  const apiCalls: unknown[][] = [];
  const commands = new HarnessTurnCommands(
    (key) => key,
    async <T>(...args: unknown[]) => {
      apiCalls.push(args);
      if (apiCalls.length === 1) throw Error("delivery uncertain");
      return { runId: "run" } as T;
    },
  );
  const input = {
    clientUserMessageId: "client",
    expectedTurnId: "run",
    input: [
      { type: "text", text: "First" },
      { type: "text", text: "Second" },
      { type: "localImage", path: "fixture" },
    ],
  };
  await expect(commands.send("thread", input, true)).rejects.toThrow("delivery uncertain");
  expect(await commands.send("thread", input, true)).toEqual({ turn: { id: "run", status: "inProgress", items: [] } });
  expect(apiCalls[0]).toEqual(apiCalls[1]);
  expect(apiCalls[1]).toEqual([
    "/api/personal/harness/conversations/thread/steer",
    "POST",
    {
      requestId: expect.any(String),
      clientId: "client",
      text: "First\n\nSecond",
      attachmentIds: ["fixture"],
      expectedTurnId: "run",
    },
    undefined,
    true,
  ]);
  await expect(commands.send("thread", { input: [null] }, false)).rejects.toThrow("harness.errorInvalidInput");
  expect(apiCalls).toHaveLength(2);
});
