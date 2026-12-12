import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { assembleIdentity } from "../../src/client/application/identity.js";
import { composerInputKey } from "../../src/shared/engine/composer-input.js";

test("legacy replay reuses the live bubble by client ID in either order", () => {
  const dom = new JSDOM("<main></main>");
  try {
    const { document } = dom.window;
    const root = document.querySelector("main")!;
    const content = [{ type: "text" as const, text: "Same text" }];
    const items = new Map<string, HTMLElement>();
    const identity = assembleIdentity({
      state: { items },
      mutations: { collection: () => items },
    } as unknown as Parameters<typeof assembleIdentity>[0]);
    const liveId = "01a226b3-a876-7431-933a-ec1d63ee2214";
    for (const [existingId, nextId] of [
      [liveId, "item-1"],
      ["item-1", liveId],
    ]) {
      const original = document.createElement("article");
      original.dataset.userTurnId = "turn";
      original.dataset.clientId = "local-first";
      original.dataset.inputKey = composerInputKey(content);
      root.replaceChildren(original);
      items.clear();
      items.set(existingId, original);
      const alias = { id: nextId, type: "userMessage" as const, content, clientId: "local-first" };
      expect(identity.claimEquivalentUserMessage(alias, root, "turn")).toBe(original);
      expect(items.get(nextId)).toBe(original);
      expect(
        identity.claimEquivalentUserMessage({ ...alias, id: "item-2", clientId: "local-second" }, root, "turn"),
      ).toBeNull();
      expect(identity.claimEquivalentUserMessage({ ...alias, id: "item-3" }, root, "different-turn")).toBeNull();
    }
  } finally {
    dom.window.close();
  }
});
