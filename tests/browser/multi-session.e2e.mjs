import { createBrowserFixture } from "../support/browser-runtime.mjs";
import assert from "node:assert/strict";
import { launchOptions } from "../support/browser-runtime.mjs";
const runtime = await createBrowserFixture();
const base = runtime.base;
let browser;
try {
  browser = await runtime.launchBrowser(launchOptions());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug);
  await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.modelLoadStatus === "ready");
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    if (api.state.ws) api.state.ws.onmessage = null;
    api.state.events?.close();
    api.mutations.set("transport", "sse");
    window.calls = [];
    window.delayed = new Map();
    window.hold = new Set();
    const original = window.fetch;
    window.fetch = async (resource, options = {}) => {
      const url = new URL(typeof resource === "string" ? resource : resource.url, location.href);
      if (url.pathname !== "/api/rpc" && url.pathname !== "/api/engine/respond") return original(resource, options);
      const call = JSON.parse(options.body);
      window.calls.push(call);
      if (url.pathname === "/api/engine/respond") return Response.json({ type: "ack", id: call.id });
      const key = `${call.method}:${call.params.threadId || ""}`;
      if (window.hold.has(key))
        return new Promise((resolve) =>
          window.delayed.set(key, (result) => resolve(Response.json({ type: "rpc/result", id: call.id, result }))),
        );
      const thread = {
        id: call.params.threadId,
        name: call.params.threadId,
        cwd: api.state.config.defaultCwd,
        turns: [],
        canAcceptDirectInput: true,
      };
      return Response.json({ type: "rpc/result", id: call.id, result: { thread, data: [] } });
    };
    api.mutations.set(
      "threads",
      ["A", "B"].map((id) => ({
        id,
        name: id,
        cwd: api.state.config.defaultCwd,
        turns: [],
        canAcceptDirectInput: true,
      })),
    );
  });
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  const isolated = await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.notify("turn/started", { threadId: "A", turn: { id: "turn-A" } });
    api.notify("item/started", {
      threadId: "A",
      turnId: "turn-A",
      item: { id: "message-A", type: "agentMessage", text: "A only" },
    });
    const before = document.querySelector("#conversation").innerHTML;
    api.notify("item/started", {
      threadId: "B",
      turnId: "turn-B",
      item: { id: "message-B", type: "agentMessage", text: "B secret" },
    });
    api.notify("item/agentMessage/delta", { threadId: "B", turnId: "turn-B", itemId: "message-B", delta: "more B" });
    api.notify("item/fileChange/patchUpdated", { threadId: "B", turnId: "turn-B", itemId: "patch-B", changes: [] });
    api.notify("turn/completed", {
      threadId: "B",
      turn: { id: "turn-B", status: "completed", items: [{ id: "final-B", type: "agentMessage", text: "B final" }] },
    });
    return {
      unchanged: before === document.querySelector("#conversation").innerHTML,
      turn: document.querySelector("#sendButton").dataset.turnId,
    };
  });
  assert.deepEqual(isolated, { unchanged: true, turn: "turn-A" });
  // A slower history read must not replace B or reopen after New task.
  await page.evaluate(() => {
    window.hold.add("thread/read:A");
    window.oldOpen = globalThis.__pandaForceDebug.openThread("A");
  });
  await page.waitForFunction(() => window.delayed.has("thread/read:A"));
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  await page.evaluate(async () => {
    window.delayed.get("thread/read:A")({ thread: { id: "A", name: "stale A", turns: [] } });
    await window.oldOpen;
  });
  assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id), "B");
  await page.evaluate(() => {
    window.delayed.delete("thread/read:A");
    window.oldOpen = globalThis.__pandaForceDebug.openThread("A");
  });
  await page.waitForFunction(() => window.delayed.has("thread/read:A"));
  await page.evaluate(async () => {
    const api = globalThis.__pandaForceDebug;
    api.startNewTask();
    window.delayed.get("thread/read:A")({ thread: { id: "A", turns: [] } });
    await window.oldOpen;
    window.hold.delete("thread/read:A");
  });
  assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active), null);
  // Approval from B waits for B, survives navigation, and resolves across clients.
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.evaluate(() =>
    globalThis.__pandaForceDebug.request({
      id: 701,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "B", turnId: "turn-B", itemId: "command-B", command: "echo B" },
    }),
  );
  assert.equal(await page.locator(".approval-card").count(), 0);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  assert.equal(await page.locator(".approval-card").count(), 1);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  assert.equal(await page.locator(".approval-card").count(), 1);
  await page.evaluate(() => globalThis.__pandaForceDebug.notify("serverRequest/resolved", { requestId: 701 }));
  assert.equal(await page.locator(".approval-card").count(), 0);
  // A combined preparation/send keeps its original session after navigation.
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.mutations.edit("active", (draft) => (draft.canAcceptDirectInput = false));
    window.hold.add("turn/start:B");
  });
  await page.locator("#prompt").fill("B draft waiting for resume");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.delayed.has("turn/start:B"));
  assert.equal(
    await page.evaluate(() => window.calls.findLast((call) => call.method === "turn/start").params.pandaPrepareInput),
    true,
  );
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.locator("#prompt").fill("A independent draft");
  await page.evaluate(() => window.delayed.get("turn/start:B")({ turn: { id: "accepted-B" } }));
  assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id), "A");
  assert.equal(await page.locator("#prompt").inputValue(), "A independent draft");
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter((call) => call.method === "turn/start")
        .map((call) => ({ threadId: call.params.threadId, text: call.params.input[0].text })),
    ),
    [{ threadId: "B", text: "B draft waiting for resume" }],
  );
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  await page.locator('.user-turn[data-delivery="sent"]').waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "");
  assert.equal(
    await page.locator(".user-turn[data-delivery=sent] .user-message").textContent(),
    "B draft waiting for resume",
  );
  assert.equal(await page.locator(".user-turn[data-delivery=failed]").count(), 0);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  assert.equal(await page.locator("#prompt").inputValue(), "A independent draft");
  // Creating a session in the background still submits its first message.
  await page.evaluate(() => {
    globalThis.__pandaForceDebug.startNewTask();
    window.hold.add("thread/start:");
  });
  await page.locator("#prompt").fill("New session background message");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.delayed.has("thread/start:"));
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.locator("#prompt").fill("Keep A draft");
  await page.evaluate(() =>
    window.delayed.get("thread/start:")({ thread: { id: "C", name: "C", turns: [], canAcceptDirectInput: true } }),
  );
  await page.waitForFunction(() =>
    window.calls.some((call) => call.method === "turn/start" && call.params.threadId === "C"),
  );
  assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id), "A");
  assert.equal(await page.locator("#prompt").inputValue(), "Keep A draft");
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("C"));
  // Route recovery can supersede an uncached read; assert the visible destination after it settles.
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.active?.id === "C");
  await page.locator('.user-turn[data-delivery="sent"]').waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "");
  assert.equal(
    await page.locator(".user-turn[data-delivery=sent] .user-message").textContent(),
    "New session background message",
  );
  // Steering while combined preparation is pending retains its destination.
  await page.evaluate(async () => {
    const api = globalThis.__pandaForceDebug;
    await api.openThread("B");
    api.mutations.edit("active", (draft) => (draft.canAcceptDirectInput = false));
    api.notify("turn/started", { threadId: "B", turn: { id: "steer-B" } });
    window.hold.add("turn/steer:B");
    window.delayed.delete("turn/steer:B");
  });
  await page.locator("#prompt").fill("Background steering message");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.delayed.has("turn/steer:B"));
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.evaluate(() => window.delayed.get("turn/steer:B")({ turnId: "steer-B" }));
  await page.waitForFunction(() => window.calls.some((call) => call.method === "turn/steer"));
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter((call) => call.method === "turn/steer")
        .map((call) => ({
          threadId: call.params.threadId,
          turnId: call.params.expectedTurnId,
          text: call.params.input[0].text,
        })),
    ),
    [{ threadId: "B", turnId: "steer-B", text: "Background steering message" }],
  );
  assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id), "A");
  assert.equal(await page.locator("#prompt").inputValue(), "Keep A draft");
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  assert.equal(await page.locator(".user-turn[data-delivery=failed]").count(), 0);
  await page.waitForFunction(() => document.querySelectorAll('.user-turn[data-delivery="sent"]').length === 2);
  assert.equal(await page.locator(".user-turn[data-delivery=sent]").count(), 2);
  assert.deepEqual(errors, []);
  console.log("Multi-session isolation, navigation races, approvals, resume and drafts passed.");
} finally {
  await browser?.close();
  await runtime.dispose();
}
