import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createExecutorDialog } from "../../src/client/executors/executor-dialog.js";
import type { ExecutorCatalog } from "../../src/client/executors/executor-catalog.js";
import type { Translate } from "../../src/shared/i18n/messages.js";

test("a save completed after closing cannot close or update a reopened executor editor", async () => {
  const dom = new JSDOM('<button id="first">First</button><button id="second">Second</button>');
  const globals = {
    document: dom.window.document,
    window: dom.window,
    HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement,
  };
  const savedDescriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const dialogs = dom.window.HTMLDialogElement.prototype;
  dialogs.showModal = function () {
    this.open = true;
  };
  dialogs.close = function () {
    this.open = false;
    queueMicrotask(() => this.dispatchEvent(new dom.window.Event("close")));
  };
  const request = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      id: "stored-executor",
      name: "Saved",
      preset: "fixture-preset",
      presetVersion: 1,
      kind: "image",
      revision: 1,
      status: "connected",
    }),
  );
  const entered = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const catalog: ExecutorCatalog = {
    executors: [],
    presets: [
      {
        id: "fixture-preset",
        version: 1,
        name: "Model Provider",
        kind: "image",
        provider: "openai",
        models: [{ id: "first-model", name: "First Model" }],
      },
    ],
    credentials: [{ id: "credential", name: "Test Credential", target: "openai", revision: 1 }],
  };
  try {
    const t: Translate = (id) => id;
    const editor = createExecutorDialog(t, async () => catalog);
    const first = document.querySelector<HTMLElement>("#first")!;
    const second = document.querySelector<HTMLElement>("#second")!;
    editor.open(first, {
      catalog,
      saved: async (_, signal) => {
        entered.resolve(signal);
        await release.promise;
      },
    });
    document
      .querySelector("dialog form")!
      .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    const signal = await entered.promise;
    expect(signal.aborted).toBe(false);
    editor.close();
    expect(signal.aborted).toBe(true);
    editor.open(second, { catalog, saved: async () => {} });
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector<HTMLDialogElement>("dialog")?.open).toBe(true);
    expect(document.querySelectorAll("dialog form")).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
    editor.close();
  } finally {
    release.resolve();
    request.mockRestore();
    for (const [key, descriptor] of savedDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
