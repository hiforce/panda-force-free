import { fillComposer } from "../support/composer-settings.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { launchOptions } from "../support/browser-runtime.mjs";
import { createAppFixture } from "../support/app-fixture.mjs";
const runtime = await createAppFixture();
const base = runtime.base;
let browser;
async function fixture(page, entries = []) {
  await page.evaluate(async (entries) => {
    const api = globalThis.__pandaForceDebug;
    if (api.state.ws) api.state.ws.onmessage = null;
    api.state.events?.close();
    api.mutations.set("transport", "sse");
    window.__queueCalls = [];
    window.__queueEntries = entries;
    window.__queueHold = false;
    window.__queueReject = false;
    window.__queueLost = false;
    window.__createHold = false;
    const original = window.fetch;
    window.fetch = async (resource, options = {}) => {
      const url = new URL(typeof resource === "string" ? resource : resource.url, location.href);
      if (url.pathname !== "/api/rpc") return original(resource, options);
      const call = JSON.parse(options.body);
      window.__queueCalls.push(call);
      const respond = (result) => Response.json({ type: "rpc/result", id: call.id, result });
      const id = call.params.threadId || "new-queue-thread";
      if (call.method === "thread/start" && window.__createHold)
        return new Promise(
          (resolve) =>
            (window.__createRelease = () =>
              resolve(
                respond({ thread: { id, canAcceptDirectInput: true, cwd: api.state.config.defaultCwd, turns: [] } }),
              )),
        );
      if (call.method === "thread/queue/list") {
        const entries = id === "B" ? [] : window.__queueEntries;
        const data = window.__legacyQueueList ? entries.map(({ id, input }) => ({ id, input })) : entries;
        return respond({ data, nextCursor: null });
      }
      if (call.method === "thread/queue/add") {
        if (window.__queueReject) return Response.json({ type: "rpc/error", id: call.id, error: "Queue rejected" });
        const queuedSubmission = {
          id: `native-${call.params.clientUserMessageId}`,
          clientUserMessageId: call.params.clientUserMessageId,
          input: call.params.input,
        };
        const accept = () => {
          window.__queueEntries.push(queuedSubmission);
          api.notify("thread/queue/changed", { threadId: id });
          return respond({ queuedSubmission });
        };
        if (window.__queueLost) {
          window.__queueEntries.push(queuedSubmission);
          throw new TypeError("Ack lost");
        }
        if (window.__legacyListBeforeAck) {
          window.__queueEntries.push(queuedSubmission);
          api.notify("thread/queue/changed", { threadId: id });
          return new Promise((resolve) => (window.__legacyQueueAck = () => resolve(respond({ queuedSubmission }))));
        }
        if (window.__queueHold) return new Promise((resolve) => (window.__queueRelease = () => resolve(accept())));
        return accept();
      }
      if (call.method === "thread/queue/delete") {
        window.__queueEntries = window.__queueEntries.filter((entry) => entry.id !== call.params.queuedSubmissionId);
        api.notify("thread/queue/changed", { threadId: id });
        return respond({});
      }
      const thread = {
        id,
        name: id,
        cwd: api.state.config.defaultCwd,
        canAcceptDirectInput: true,
        turns:
          id === "A"
            ? [
                {
                  id: "old-turn",
                  status: "inProgress",
                  items: [{ id: "old-user", type: "userMessage", content: [{ type: "text", text: "Same text" }] }],
                },
              ]
            : [],
      };
      return respond({ thread, data: api.state.threads });
    };
    api.mutations.set(
      "threads",
      ["A", "B"].map((id) => ({ id, name: id, cwd: api.state.config.defaultCwd, turns: [] })),
    );
    await api.openThread("A");
    api.notify("turn/started", { threadId: "A", turn: { id: "old-turn" } });
  }, entries);
}
try {
  browser = await chromium.launch(launchOptions());
  const context = await browser.newContext();
  await runtime.signIn(context);
  await context.addInitScript(() => {
    if (window === window.top) localStorage.setItem("panda-force-locale", "en");
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + "/task/A", { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
  await page.waitForFunction(() => !document.body.classList.contains("workspace-booting"));
  await fixture(page);
  assert.equal(await page.locator("[data-composer-control=dictation]").count(), 0);
  await page.evaluate(() => (window.__queueHold = true));
  await fillComposer(page, "Same text");
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => Boolean(window.__queueRelease));
  assert.equal(await page.locator(".message-queue-row[data-status=sending]").textContent(), "Same textQueueing…");
  assert.equal(await page.locator("#prompt").inputValue(), "");
  await fillComposer(page, "Blocked duplicate");
  assert.equal(await page.locator("#queueButton").isDisabled(), true);
  await page.locator("#prompt").press("Tab");
  assert.equal(
    await page.evaluate(() => window.__queueCalls.filter((call) => call.method === "thread/queue/add").length),
    1,
  );
  await fillComposer(page, "");
  await page.evaluate(() => {
    window.__queueHold = false;
    window.__queueRelease();
  });
  await page.waitForFunction(() => document.querySelector(".message-queue-row")?.dataset.status === "queued");
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("B"));
  assert.equal(await page.locator("#messageQueue").isVisible(), false);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("A"));
  await page.waitForFunction(() => document.querySelector(".message-queue-row[data-status=queued]"));
  // A new browser reads the native queue, rather than relying on the first page's memory.
  const saved = await page.evaluate(() => window.__queueEntries);
  const second = await context.newPage();
  await second.goto(base + "/task/A", { waitUntil: "networkidle" });
  await second.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
  await fixture(second, saved);
  await second.waitForFunction(() => document.querySelector(".message-queue-row[data-status=queued]"));
  assert.equal(await second.locator(".message-queue-text").textContent(), "Same text");
  await second.close();
  // The queue disappears from the server before the echo; retain the text until it arrives.
  const clientId = saved[0].clientUserMessageId;
  await page.evaluate(() => {
    window.__queueEntries = [];
    globalThis.__pandaForceDebug.notify("thread/queue/changed", { threadId: "A" });
  });
  await page.waitForFunction(() => document.querySelector(".message-queue-row")?.dataset.status === "starting");
  await page.evaluate((clientId) => {
    const api = globalThis.__pandaForceDebug;
    api.notify("turn/started", { threadId: "A", turn: { id: "next-turn" } });
    api.notify("item/started", {
      threadId: "A",
      turnId: "next-turn",
      item: { id: "queue-echo", clientId, type: "userMessage", content: [{ type: "text", text: "Same text" }] },
    });
  }, clientId);
  assert.equal(await page.locator("#messageQueue").isVisible(), false);
  assert.equal(await page.locator(".user-message").count(), 2);
  // Tab queues, but composition confirmation and Shift+Tab do not.
  await fillComposer(page, "Tab message");
  await page.locator("#prompt").evaluate((input) => {
    input.dispatchEvent(new CompositionEvent("compositionstart"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    input.dispatchEvent(new CompositionEvent("compositionend"));
  });
  assert.equal(
    await page.evaluate(() => window.__queueCalls.filter((call) => call.method === "thread/queue/add").length),
    1,
  );
  await page.locator("#prompt").press("Shift+Tab");
  await page.locator("#prompt").focus();
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => document.querySelector(".message-queue-row[data-status=queued]"));
  await page.locator(".message-queue-cancel").click();
  await page.waitForFunction(() => document.querySelector("#messageQueue").hidden);
  // Rejections restore the draft; lost acks reconcile using the server snapshot, without retrying add.
  await page.evaluate(() => (window.__queueReject = true));
  await fillComposer(page, "Rejected draft");
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => document.querySelector(".message-queue-row[data-status=failed]"));
  assert.equal(await page.locator("#prompt").inputValue(), "Rejected draft");
  await page.locator(".message-queue-cancel").click();
  const queuedRequests = await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    window.__queueReject = false;
    api.mutations.set("transport", "connecting");
    api.mutations.set("ws", null);
    return window.__queueCalls.filter((call) => call.method === "thread/queue/add").length;
  });
  await fillComposer(page, "Unsent queued draft");
  await page.locator("#prompt").press("Tab");
  const unsent = page.locator('.message-queue-row[data-status="failed"]').filter({ hasText: "Unsent queued draft" });
  await unsent.waitFor();
  assert.equal(await page.locator("#prompt").inputValue(), "Unsent queued draft");
  await page.getByText(/The connection was interrupted before your message was sent/).waitFor();
  assert.equal(
    await page.evaluate(() => window.__queueCalls.filter((call) => call.method === "thread/queue/add").length),
    queuedRequests,
  );
  await unsent.locator(".message-queue-cancel").click();
  await page.evaluate(() => {
    globalThis.__pandaForceDebug.mutations.set("transport", "sse");
    window.__queueLost = true;
  });
  await fillComposer(page, "Lost ack");
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => document.querySelector(".message-queue-row[data-status=queued]"));
  assert.equal(
    await page.evaluate(
      () =>
        window.__queueCalls.filter(
          (call) => call.method === "thread/queue/add" && call.params.input[0].text === "Lost ack",
        ).length,
    ),
    1,
  );
  await page.locator(".message-queue-cancel").click();
  await page.waitForFunction(() => document.querySelector("#messageQueue").hidden);
  await page.evaluate(() => {
    window.__queueLost = false;
    window.__legacyQueueList = true;
  });
  for (const earlyList of [false, true]) {
    const text = earlyList ? "Legacy list before ack" : "Legacy list after ack";
    await page.evaluate((early) => {
      window.__legacyListBeforeAck = early;
    }, earlyList);
    await fillComposer(page, text);
    await page.locator("#prompt").press("Tab");
    if (earlyList) {
      await page.waitForFunction(() => Boolean(window.__legacyQueueAck));
      await page.locator('.message-queue-row[data-status="queued"]').filter({ hasText: text }).waitFor();
      await page.evaluate(() => window.__legacyQueueAck());
    }
    await page.waitForFunction((input) => {
      const rows = [...document.querySelectorAll(".message-queue-row")];
      return rows.length === 1 && rows[0].dataset.status === "queued" && rows[0].textContent.includes(input);
    }, text);
    await page.locator(".message-queue-cancel").click();
    await page.locator("#messageQueue").waitFor({ state: "hidden" });
  }
  await page.evaluate(() => {
    window.__legacyListBeforeAck = false;
    window.__legacyQueueList = false;
  });
  await page.evaluate(() => {
    window.__queueLost = false;
    window.__createHold = true;
    globalThis.__pandaForceDebug.startNewTask();
  });
  await fillComposer(page, "New session queue");
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => Boolean(window.__createRelease));
  assert.equal(await page.locator(".message-queue-text").textContent(), "New session queue");
  await page.evaluate(() => window.__createRelease());
  await page.waitForFunction(() => document.querySelector(".message-queue-row[data-status=queued]"));
  assert.equal(
    await page.evaluate(() =>
      window.__queueCalls.some((call) => call.method === "turn/steer" || call.method === "turn/start"),
    ),
    false,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator("#queueButton").isVisible(), false);
  assert.ok(
    await page.locator("#composerSettingsButton").evaluate((node) => node.getBoundingClientRect().right <= innerWidth),
  );
  await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("zh-CN"));
  await fillComposer(page, "Queue");
  await page.locator("#prompt").press("Tab");
  await page.waitForFunction(() => document.querySelectorAll(".message-queue-row[data-status=queued]").length === 2);
  assert.equal(await page.locator(".message-queue-text").last().textContent(), "Queue");
  assert.equal(await page.locator(".message-queue-status").last().textContent(), "已排队");
  assert.deepEqual(errors, []);
  console.log("message queue e2e passed");
} finally {
  await browser?.close();
  await runtime.dispose();
}
