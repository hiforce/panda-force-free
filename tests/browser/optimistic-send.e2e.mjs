import { fillComposer } from "../support/composer-settings.mjs";
import { createBrowserFixture } from "../support/browser-runtime.mjs";
import assert from "node:assert/strict";
import { launchOptions } from "../support/browser-runtime.mjs";
const runtime = await createBrowserFixture();
const base = runtime.base;
let browser;
try {
  browser = await runtime.launchBrowser(launchOptions());
  const context = await browser.newContext();
  await context.addInitScript(() => {
    if (window === window.top) localStorage.setItem("panda-force-locale", "en");
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + "/new", { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
  await page.waitForFunction(() => !document.body.classList.contains("workspace-booting"));
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    if (api.state.ws) api.state.ws.onmessage = null;
    api.state.events?.close();
    api.mutations.set("transport", "sse");
    window.__sendHolds = new Set();
    window.__sendDelayed = new Map();
    window.__sendCalls = [];
    window.__sendOldItems = [
      { id: "older-user", type: "userMessage", content: [{ type: "text", text: "Slow message" }] },
    ];
    const original = window.fetch;
    window.fetch = async (resource, options = {}) => {
      const url = new URL(typeof resource === "string" ? resource : resource.url, location.href);
      if (url.pathname !== "/api/rpc") return original(resource, options);
      const call = JSON.parse(options.body);
      window.__sendCalls.push(call);
      const key = call.method;
      if (window.__sendHolds.has(key))
        return new Promise((resolve, reject) =>
          window.__sendDelayed.set(key, {
            resolve: (result) => resolve(Response.json({ type: "rpc/result", id: call.id, result })),
            reject,
          }),
        );
      if (window.__sendPreparationTimeout && key === "turn/steer")
        return Response.json({
          type: "rpc/error",
          id: call.id,
          code: "input_preparation_timeout",
          error: "Conversation preparation exceeded its deadline",
        });
      if (window.__sendReceiptTimeout && key === "turn/steer")
        return Response.json({ type: "rpc/error", id: call.id, code: "bridge_timeout", error: "引擎请求超时" });
      if (window.__sendReject && key === "turn/start")
        return Response.json({ type: "rpc/error", id: call.id, error: "Rejected message" });
      const id = call.params.threadId || "new-thread";
      const thread = {
        id,
        name: id,
        cwd: api.state.config.defaultCwd,
        canAcceptDirectInput: true,
        turns: id === "A" ? [{ id: "older-turn", status: "completed", items: window.__sendOldItems }] : [],
      };
      return Response.json({
        type: "rpc/result",
        id: call.id,
        result: { thread, data: api.state.threads, turn: { id: "accepted-turn" } },
      });
    };
    api.startNewTask();
    window.__sendHolds.add("thread/start");
    window.__sendHolds.add("turn/start");
  });
  await fillComposer(page, "Immediate first message");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.__sendDelayed.has("thread/start"));
  assert.equal(await page.locator(".user-message").textContent(), "Immediate first message");
  assert.equal(await page.locator(".user-turn").getAttribute("data-delivery"), "sending");
  assert.equal(await page.locator("#prompt").inputValue(), "");
  await page.evaluate(() =>
    window.__sendDelayed.get("thread/start").resolve({
      thread: {
        id: "new-thread",
        name: "new-thread",
        cwd: globalThis.__pandaForceDebug.state.config.defaultCwd,
        turns: [],
        canAcceptDirectInput: true,
      },
    }),
  );
  await page.waitForFunction(() => window.__sendDelayed.has("turn/start"));
  assert.equal(await page.locator(".user-message").textContent(), "Immediate first message");
  await fillComposer(page, "Duplicate during creation");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  assert.equal(await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/start").length), 1);
  assert.equal(await page.locator(".user-message").count(), 1);
  await fillComposer(page, "");
  // Receiving the echoed message releases the composer even before the RPC ack.
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.notify("turn/started", { threadId: "new-thread", turn: { id: "accepted-turn" } });
    api.notify("item/completed", {
      threadId: "new-thread",
      turnId: "accepted-turn",
      item: { id: "first-echo", type: "userMessage", content: [{ type: "text", text: "Immediate first message" }] },
    });
    window.__sendHolds.add("turn/steer");
  });
  await fillComposer(page, "Steer after early echo");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.__sendDelayed.has("turn/steer"));
  await page.evaluate(() => {
    window.__sendHolds.delete("turn/start");
    window.__sendDelayed.get("turn/start").resolve({ turn: { id: "accepted-turn" } });
  });
  await page.evaluate(() => {
    const call = window.__sendCalls.findLast((call) => call.method === "turn/steer");
    globalThis.__pandaForceDebug.notify("item/completed", {
      threadId: call.params.threadId,
      turnId: call.params.expectedTurnId,
      item: { id: "native-before-steer-ack", type: "userMessage", content: call.params.input },
    });
  });
  await fillComposer(page, "Duplicate during steer");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  assert.equal(await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/steer").length), 1);
  await fillComposer(page, "");
  await page.evaluate(() => {
    window.__sendHolds.clear();
    window.__sendDelayed.get("turn/steer").resolve({ turnId: "accepted-turn" });
  });
  await page.waitForFunction(() => document.querySelector(".user-turn")?.dataset.delivery === "sent");
  const earlyEcho = page.locator(".user-turn").filter({ hasText: "Steer after early echo" });
  await earlyEcho.and(page.locator('[data-optimistic-user="true"]')).waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(await earlyEcho.count(), 1, "an early native echo and successful rpc must show one steering message");
  await earlyEcho.locator(".steer-message-status").getByText("Sent", { exact: true }).waitFor();
  await page.evaluate(() => (window.__sendPreparationTimeout = true));
  await fillComposer(page, "Keep unsent steering draft");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  const rejected = page.locator(".user-turn").filter({ hasText: "Keep unsent steering draft" });
  await rejected.locator(".steer-message-status").getByText("Send failed", { exact: true }).waitFor();
  assert.equal(await rejected.getAttribute("data-delivery"), "failed");
  assert.equal(await page.locator("#prompt").inputValue(), "Keep unsent steering draft");
  await page
    .getByText("The conversation took too long to prepare. Your message was kept and was not sent. Please try again.", {
      exact: true,
    })
    .waitFor();
  const steerCalls = await page.evaluate(() => {
    window.__sendPreparationTimeout = false;
    const api = globalThis.__pandaForceDebug;
    api.mutations.set("transport", "connecting");
    api.mutations.set("ws", null);
    return window.__sendCalls.filter((call) => call.method === "turn/steer").length;
  });
  await fillComposer(page, "Keep draft while reconnecting");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  const reconnecting = page.locator(".user-turn").filter({ hasText: "Keep draft while reconnecting" });
  await reconnecting.locator(".steer-message-status").getByText("Send failed", { exact: true }).waitFor();
  assert.equal(await reconnecting.getAttribute("data-delivery"), "failed");
  assert.equal(await page.locator("#prompt").inputValue(), "Keep draft while reconnecting");
  await page.getByText(/The connection was interrupted before your message was sent/).waitFor();
  assert.equal(
    await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/steer").length),
    steerCalls,
  );
  await page.evaluate(() => globalThis.__pandaForceDebug.mutations.set("transport", "sse"));
  await fillComposer(page, "");
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.notify("item/completed", {
      threadId: "new-thread",
      turnId: "accepted-turn",
      item: {
        id: "older-native-item",
        type: "userMessage",
        content: [{ type: "text", text: "Confirm only after native echo" }],
      },
    });
    window.__sendReceiptTimeout = true;
  });
  await fillComposer(page, "Confirm only after native echo");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  const uncertain = page.locator(".user-turn[data-delivery=unconfirmed]");
  await uncertain.locator(".steer-message-status").getByText("Delivery unconfirmed", { exact: true }).waitFor();
  assert.equal(await uncertain.locator(".user-message").textContent(), "Confirm only after native echo");
  assert.equal(await page.locator("#prompt").inputValue(), "");
  const submissions = await page.evaluate(
    () =>
      window.__sendCalls.filter(
        (call) => call.method === "turn/steer" && call.params.input[0]?.text === "Confirm only after native echo",
      ).length,
  );
  assert.equal(submissions, 1);
  const pendingNotice = page.locator("#persistentErrors").getByText("Delivery unconfirmed", { exact: true });
  await pendingNotice.waitFor();
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    const call = window.__sendCalls.findLast((call) => call.method === "turn/steer");
    api.notify("item/completed", {
      threadId: call.params.threadId,
      turnId: call.params.expectedTurnId,
      item: {
        id: "host-user-accepted-turn-1",
        type: "userMessage",
        content: call.params.input,
      },
    });
  });
  assert.equal(await uncertain.count(), 1, "same-turn replay with another ID must not confirm delivery");
  assert.equal(await pendingNotice.count(), 1);
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    const call = window.__sendCalls.findLast((call) => call.method === "turn/steer");
    api.notify("item/completed", {
      threadId: call.params.threadId,
      turnId: call.params.expectedTurnId,
      item: {
        id: "late-echo",
        clientId: call.params.clientUserMessageId,
        type: "userMessage",
        content: call.params.input,
      },
    });
    window.__sendReceiptTimeout = false;
  });
  await page
    .locator('.user-turn[data-item-id="late-echo"] .steer-message-status')
    .getByText("Sent", { exact: true })
    .waitFor();
  assert.equal(await uncertain.count(), 0);
  assert.equal(await page.locator(".user-turn").filter({ hasText: "Confirm only after native echo" }).count(), 2);
  await pendingNotice.waitFor({ state: "hidden" });
  // Repeated text from an older turn must not consume the new pending bubble.
  await page.evaluate(async () => {
    const api = globalThis.__pandaForceDebug;
    api.mutations.set(
      "threads",
      ["A", "B"].map((id) => ({ id, name: id, cwd: api.state.config.defaultCwd, turns: [] })),
    );
    await api.openThread("A");
    api.mutations.edit("active", (draft) => (draft.canAcceptDirectInput = false));
    window.__sendDelayed.clear();
    window.__sendHolds.add("turn/start");
    window.__existingSendCallStart = window.__sendCalls.length;
  });
  await fillComposer(page, "Slow message");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.__sendDelayed.has("turn/start"));
  assert.deepEqual(
    await page.evaluate(() => {
      return window.__sendCalls
        .slice(window.__existingSendCallStart)
        .filter((call) => ["thread/resume", "turn/start", "turn/steer"].includes(call.method))
        .map((call) => ({ method: call.method, prepare: call.params.pandaPrepareInput }));
    }),
    [{ method: "turn/start", prepare: true }],
  );
  assert.equal(await page.locator(".user-turn[data-delivery=sending]").count(), 1);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  assert.equal(await page.locator(".user-turn[data-delivery=sending]").count(), 1);
  assert.equal(await page.locator(".user-message").count(), 2);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  assert.equal(await page.locator(".user-turn[data-delivery=sending]").count(), 0);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  assert.equal(await page.locator(".user-turn[data-delivery=sending]").count(), 1);
  await page.evaluate(() => {
    window.__sendHolds.clear();
    window.__sendDelayed.get("turn/start").resolve({ turn: { id: "accepted-A" } });
  });
  await page.waitForFunction(() => document.querySelector(".user-turn[data-delivery=sent]"));
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.notify("item/completed", {
      threadId: "A",
      turnId: "accepted-A",
      item: { id: "echo-A", type: "userMessage", content: [{ type: "text", text: "Slow message" }] },
    });
  });
  assert.equal(await page.locator(".user-message").count(), 2);
  assert.equal(await page.locator(".user-turn[data-optimistic-user=true]").count(), 0);
  // A lost acknowledgement retains the message without automatically resending it.
  await page.evaluate(() => {
    window.__sendHolds.add("turn/start");
    window.__sendDelayed.clear();
  });
  await fillComposer(page, "Acknowledgement lost");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.__sendDelayed.has("turn/start"));
  const before = await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/start").length);
  await page.evaluate(() => {
    window.__sendHolds.clear();
    window.__sendDelayed.get("turn/start").reject(new TypeError("Network unavailable"));
  });
  await page.waitForFunction(() => document.querySelector(".user-turn[data-delivery=unconfirmed]"));
  assert.equal(
    await page.locator(".user-turn[data-delivery=unconfirmed] .user-message").textContent(),
    "Acknowledgement lost",
  );
  assert.equal(
    await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/start").length),
    before,
  );
  await page.evaluate(() =>
    globalThis.__pandaForceDebug.notify("item/completed", {
      threadId: "A",
      turnId: "late-turn",
      item: { id: "late-echo", type: "userMessage", content: [{ type: "text", text: "Acknowledgement lost" }] },
    }),
  );
  assert.equal(await page.locator(".user-turn[data-delivery=unconfirmed]").count(), 0);
  // A server-side timeout after dispatch also leaves delivery uncertain. Never
  // restore the draft or retry automatically: the daemon may have accepted it.
  await page.evaluate(() => {
    window.__sendHolds.add("turn/start");
    window.__sendDelayed.clear();
  });
  await fillComposer(page, "Daemon acknowledgement timed out");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => window.__sendDelayed.has("turn/start"));
  const timeoutBefore = await page.evaluate(
    () => window.__sendCalls.filter((call) => call.method === "turn/start").length,
  );
  await page.evaluate(() => {
    window.__sendHolds.clear();
    window.__sendDelayed.get("turn/start").reject(new Error("Codex request timed out: turn/start"));
  });
  await page.waitForFunction(() => document.querySelector(".user-turn[data-delivery=unconfirmed]"));
  assert.equal(await page.locator("#prompt").inputValue(), "");
  assert.equal(
    await page.evaluate(() => window.__sendCalls.filter((call) => call.method === "turn/start").length),
    timeoutBefore,
  );
  await page.evaluate(() => {
    window.__sendReject = true;
  });
  await fillComposer(page, "Rejected message");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector(".user-turn[data-delivery=failed]"));
  assert.equal(await page.locator("#prompt").inputValue(), "Rejected message");
  assert.equal(await page.locator(".user-turn[data-delivery=failed] .user-message").textContent(), "Rejected message");
  assert.deepEqual(errors, []);
  console.log(
    "Weak-network immediate display, history preservation, session isolation, echo merging and failure states passed.",
  );
} finally {
  await browser?.close();
  await runtime.dispose();
}
