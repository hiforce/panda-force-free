import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { mountComposerMemoryMode } from "../../src/client/composer/memory-mode.js";

test("a completed private start consumes only the selection sent with that request", () => {
  const page = new JSDOM("<main><textarea id='prompt'></textarea></main>", { url: "http://localhost/new" });
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: page.window.document },
    location: { configurable: true, value: page.window.location },
  });
  try {
    const state = { active: null, newSessionProjectId: "first" };
    const mode = mountComposerMemoryMode(page.window.document.querySelector("#prompt")!, state, (id) => id);
    mode.bind(() => mode.sync(true));
    mode.sync(true);
    const toggle = page.window.document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    toggle.click();
    expect(mode.startSelection("second")).toBeUndefined();
    const first = mode.startSelection("first")!;
    expect(first).toBeDefined();
    expect(mode.startSelection("first")).toBe(first);

    state.newSessionProjectId = "second";
    mode.sync(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    toggle.click();
    const second = mode.startSelection("second")!;
    expect(second).toBeDefined();
    mode.started(first);
    mode.sync(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(mode.startSelection("second")).toBe(second);

    toggle.click();
    toggle.click();
    const replacement = mode.startSelection("second")!;
    mode.started(second);
    expect(mode.startSelection("second")).toBe(replacement);
    mode.started(replacement);
    mode.sync(true);
    expect(mode.selected()).toBe(false);
    expect(toggle.getAttribute("aria-describedby")).toBeNull();
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
    page.window.close();
  }
});
