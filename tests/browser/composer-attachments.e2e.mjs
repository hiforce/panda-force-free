import { createBrowserFixture } from "../support/browser-runtime.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { artifact, launchOptions } from "../support/browser-runtime.mjs";
const png = readFileSync(new URL("../../public/assets/panda-icon.png", import.meta.url));
const image = { name: "截图.png", mimeType: "image/png", buffer: png };
const notes = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Attachment notes") };
const runtime = await createBrowserFixture();
const base = runtime.base;
let browser;
try {
  assert.equal((await fetch(`${base}/api/attachments`, { headers: runtime.headers })).status, 405);
  assert.equal(
    (
      await fetch(`${base}/api/attachments?name=fake.png`, {
        method: "POST",
        headers: runtime.headers,
        body: "invalid",
      })
    ).status,
    400,
  );
  assert.equal(
    (await fetch(`${base}/api/attachments?name=empty.txt`, { method: "POST", headers: runtime.headers, body: "" }))
      .status,
    400,
  );
  assert.equal(
    (
      await fetch(`${base}/api/attachments?name=cross-site.txt`, {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
        body: "denied",
      })
    ).status,
    401,
  );
  browser = await runtime.launchBrowser(launchOptions());
  const context = await browser.newContext({ viewport: { width: 1018, height: 760 } });
  await context.addInitScript(() => {
    if (window === window.top) {
      localStorage.clear();
      localStorage.setItem("panda-force-locale", "en");
    }
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The landing page defers session transport until a conversation route opens.
  await page.goto(base + "/task/old-alpha", { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.active?.id === "old-alpha");
  await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.config.defaultCwd);
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    const channel = api.state.ws ?? api.state.events;
    if (!channel?.onmessage) throw Error("no receive on " + api.state.transport);
    window.__attachmentReceive = channel.onmessage;
    channel.onmessage = null;
    api.state.events?.close();
    api.mutations.set("transport", "sse");
    api.startNewTask();
    (api.mutations.set("active", {
      id: "attachment-thread",
      cwd: api.state.config.defaultCwd,
      turns: [],
      canAcceptDirectInput: true,
    }),
      api.workbench.threadOpened(api.state.active.id));
    window.__attachmentCalls = [];
    window.__attachmentSequence = 0;
    const original = window.fetch;
    window.fetch = async (resource, options = {}) => {
      const url = new URL(typeof resource === "string" ? resource : resource.url, location.href);
      if (url.pathname !== "/api/rpc") return original(resource, options);
      const payload = JSON.parse(options.body);
      window.__attachmentCalls.push(payload);
      if (["turn/start", "turn/steer", "thread/queue/add"].includes(payload.method) && window.__attachmentFail)
        return Response.json({ type: "rpc/error", id: payload.id, error: "Attachment submission rejected" });
      if (payload.method === "turn/steer" && window.__attachmentNoActive)
        return Response.json({ type: "rpc/error", id: payload.id, error: "no active turn to steer" });
      let result = { data: [] };
      if (payload.method === "turn/start")
        result = { turn: { id: `attachment-turn-${++window.__attachmentSequence}` } };
      if (payload.method === "thread/queue/add") result = { queuedSubmission: { id: "attachment-queue" } };
      if (["thread/read", "thread/start"].includes(payload.method))
        result = {
          thread: {
            id: payload.params.threadId || "new-attachment-thread",
            name: "Attachment task",
            cwd: api.state.config.defaultCwd,
            turns: window.__snapshotTurns || [],
            canAcceptDirectInput: true,
          },
        };
      if (payload.method === "host/thread/live") result = { active: false };
      return Response.json({ type: "rpc/result", id: payload.id, result });
    };
  });
  const prompt = page.locator("#prompt");
  const chooserPromise = page.waitForEvent("filechooser");
  await page.click('[data-composer-control="add"]');
  await page.click('[data-add-upload="files"]');
  await (await chooserPromise).setFiles([image, notes]);
  await page.waitForFunction(
    () =>
      globalThis.__pandaForceDebug.state.composerAttachments.length === 2 &&
      globalThis.__pandaForceDebug.state.composerAttachments.every((file) => file.status === "ready"),
  );
  const attachments = await page.evaluate(() => globalThis.__pandaForceDebug.state.composerAttachments);
  assert.equal(attachments[0].kind, "image");
  assert.equal(attachments[1].kind, "file");
  assert.ok(attachments.every((file) => file.path.startsWith(join(runtime.alpha, "attachments", "input"))));
  assert.deepEqual(readFileSync(attachments[0].path), png);
  await page.waitForFunction(() => document.querySelector(".composer-attachment-preview img")?.naturalWidth > 0);
  assert.equal(
    (
      await fetch(`${base}/api/images/local?path=${encodeURIComponent(attachments[0].path)}`, {
        headers: runtime.headers,
      })
    ).headers.get("content-type"),
    "image/png",
  );
  assert.equal(
    await (
      await fetch(`${base}/api/files/download?path=${encodeURIComponent(attachments[1].path)}`, {
        headers: runtime.headers,
      })
    ).text(),
    "Attachment notes",
  );
  await page.click(".composer-attachment-preview");
  await page.waitForFunction(() => document.querySelector("#imageViewer").open);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: artifact("composer-attachments-desktop.png"), animations: "disabled" });
  await prompt.fill("Review these attachments");
  await page.click("#sendButton");
  await page.waitForFunction(() => document.querySelector('.user-turn[data-delivery="sent"]'));
  const call = await page.evaluate(() => window.__attachmentCalls.find((call) => call.method === "turn/start"));
  assert.equal(call.params.input[0].text, "Review these attachments");
  assert.deepEqual(call.params.input[1], { type: "localImage", path: attachments[0].path });
  assert.ok(call.params.input[2].text.includes(attachments[1].path));
  await page.waitForFunction(() => document.querySelector(".user-message-images img")?.naturalWidth > 0);
  assert.equal(await page.locator("#composerAttachments").isHidden(), true);
  // An echoed image message replaces its optimistic row.
  await page.evaluate(
    (call) =>
      globalThis.__pandaForceDebug.notify("item/completed", {
        threadId: "attachment-thread",
        turnId: "attachment-turn-1",
        item: {
          id: "echo-image",
          clientId: call.params.clientUserMessageId,
          type: "userMessage",
          content: call.params.input,
        },
      }),
    call,
  );
  await page.evaluate(
    (call) =>
      globalThis.__pandaForceDebug.syncTurnSnapshot({
        id: "attachment-turn-1",
        status: "completed",
        items: [
          {
            id: "host-user-attachment-turn-1-1",
            clientId: call.params.clientUserMessageId,
            type: "userMessage",
            content: call.params.input,
          },
        ],
      }),
    call,
  );
  assert.equal(await page.locator(".user-turn").count(), 1);
  assert.equal(await page.locator(".user-message").textContent(), "Review these attachments");
  assert.equal(await page.locator(".user-message-files a").textContent(), "notes.txt");
  await page.setViewportSize({ width: 390, height: 844 });
  // Repeated live snapshots and a full history resync retain the decoded upload.
  await page.evaluate((call) => {
    const api = globalThis.__pandaForceDebug;
    window.__decodedUpload = document.querySelector(".user-message-images img");
    window.__uploadReloads = 0;
    window.__decodedUpload.addEventListener("load", () => {
      window.__uploadReloads++;
    });
    const user = {
      id: "host-user-attachment-turn-1-1",
      clientId: call.params.clientUserMessageId,
      type: "userMessage",
      content: call.params.input,
    };
    for (let index = 0; index < 5; index++) {
      api.syncTurnSnapshot({
        id: "attachment-turn-1",
        status: "completed",
        items: [user, { id: "image-reply", type: "agentMessage", text: `Reply ${index}` }],
      });
      if (document.querySelector(".user-message-images img") !== window.__decodedUpload)
        throw new Error("A live snapshot replaced the uploaded image");
    }
    window.__snapshotTurns = [
      {
        id: "attachment-turn-1",
        status: "completed",
        items: [user, { id: "image-reply", type: "agentMessage", text: "History rebuilt with retained image" }],
      },
    ];
    window.__attachmentReceive({ data: JSON.stringify({ type: "bridge/resync" }) });
  }, call);
  await page.getByText("History rebuilt with retained image", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => document.querySelector(".user-message-images img") === window.__decodedUpload),
    true,
  );
  assert.ok(await page.evaluate(() => window.__decodedUpload.naturalWidth > 0));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.__uploadReloads), 0);
  await page.setViewportSize({ width: 1018, height: 760 });
  await prompt.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await prompt.inputValue(), "Review these attachments");
  assert.equal(await page.locator(".composer-attachment").count(), 2);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator("#composerAttachments").isHidden(), true);
  // Image-only submissions must send rather than stop or do nothing.
  await page.locator("#attachmentInput").setInputFiles(image);
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.composerAttachments[0]?.status === "ready");
  await page.click("#sendButton");
  await page.waitForFunction(
    () => window.__attachmentCalls.filter((call) => call.method === "turn/start").length === 2,
  );
  const imageOnly = await page.evaluate(() =>
    window.__attachmentCalls.filter((call) => call.method === "turn/start").at(-1),
  );
  assert.equal(imageOnly.params.input.filter((item) => item.type === "localImage").length, 1);
  assert.equal(imageOnly.params.input[0].type, "localImage");
  assert.equal(
    imageOnly.params.input.filter((item) => item.type === "text").length,
    0,
    "Image-only input without selected skills must not contain empty skill metadata",
  );
  await page.evaluate(
    (call) =>
      globalThis.__pandaForceDebug.notify("item/completed", {
        threadId: "attachment-thread",
        turnId: "attachment-turn-2",
        item: {
          id: "echo-image-only",
          clientId: call.params.clientUserMessageId,
          type: "userMessage",
          content: call.params.input,
        },
      }),
    imageOnly,
  );
  assert.equal(await page.locator(".user-turn").count(), 2);
  await prompt.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await page.locator(".composer-attachment").count(), 1);
  await page.keyboard.press("Tab");
  await page.waitForFunction(() => window.__attachmentCalls.some((call) => call.method === "thread/queue/add"));
  const queue = await page.evaluate(() => window.__attachmentCalls.find((call) => call.method === "thread/queue/add"));
  assert.deepEqual(queue.params.input, imageOnly.params.input);
  await page.waitForFunction(
    () =>
      document.querySelector("#prompt").value === "" &&
      document.querySelector("#sendButton").dataset.submitMode !== "sending" &&
      globalThis.__pandaForceDebug.state.composerAttachments.length === 0,
  );
  await page.keyboard.press("ArrowUp");
  await page.evaluate(() => {
    const api = globalThis.__pandaForceDebug;
    api.syncTurnSnapshot({ id: "running-attachment-turn", status: "inProgress", items: [] });
    window.__attachmentFail = true;
  });
  await page.locator('#sendButton[data-submit-mode="steer"]:enabled').waitFor();
  assert.equal(await page.locator("#sendButton").getAttribute("data-submit-mode"), "steer");
  await page.click("#sendButton");
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.composerAttachments.length === 1);
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await page.locator(".composer-attachment").count(), 1);
  await page.evaluate(() => {
    window.__attachmentFail = false;
    window.__attachmentNoActive = true;
  });
  await page.click("#sendButton");
  await page.waitForFunction(
    () => window.__attachmentCalls.filter((call) => call.method === "turn/start").length === 3,
  );
  const fallback = await page.evaluate(() =>
    window.__attachmentCalls.filter((call) => ["turn/start", "turn/steer"].includes(call.method)).slice(-2),
  );
  assert.deepEqual(
    fallback.map((call) => call.method),
    ["turn/steer", "turn/start"],
  );
  assert.deepEqual(fallback[0].params.input, fallback[1].params.input);
  // Clipboard and drop use the same real upload path.
  await page.evaluate(async () => {
    const response = await fetch("/assets/panda-icon.png"),
      blob = await response.blob();
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], "clipboard.png", { type: "image/png" }));
    document
      .querySelector("#prompt")
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["Dropped notes"], "drop.txt", { type: "text/plain" }));
    document
      .querySelector("#composer")
      .dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(
    () =>
      globalThis.__pandaForceDebug.state.composerAttachments.length === 2 &&
      globalThis.__pandaForceDebug.state.composerAttachments.every((file) => file.status === "ready"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => globalThis.__pandaForceDebug.setSidebarOpen(false));
  await page.screenshot({ path: artifact("composer-attachments-mobile.png"), animations: "disabled" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator(".composer-attachment-remove").first().click();
  assert.equal(await page.locator(".composer-attachment").count(), 1);
  // Saved drafts retain attachments; new tasks start empty.
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("another-attachment-thread"));
  assert.equal(await page.locator(".composer-attachment").count(), 0);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("attachment-thread"));
  assert.equal(await page.locator(".composer-attachment").count(), 1);
  await page.keyboard.press("Control+Shift+k");
  assert.equal(await page.locator(".composer-attachment").count(), 0);
  // Upload failures are visible and must not be silently dropped on submit.
  await page
    .locator("#attachmentInput")
    .setInputFiles({ name: "invalid.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.composerAttachments[0]?.status === "failed");
  assert.equal(await page.locator("#sendButton").isDisabled(), true);
  await page.locator(".composer-attachment-remove").click();
  assert.equal(await page.locator("#sendButton").isDisabled(), false);
  // A delayed upload belongs to the original saved draft, never the newly opened task.
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("upload-owner"));
  let releaseUpload;
  await page.route("**/api/attachments?name=slow.txt&**", async (route) => {
    await new Promise((resolve) => (releaseUpload = resolve));
    await route.continue();
  });
  await page
    .locator("#attachmentInput")
    .setInputFiles({ name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("slow upload") });
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.composerAttachments[0]?.status === "uploading");
  assert.equal(await page.locator("#sendButton").isDisabled(), true);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("upload-other"));
  while (!releaseUpload) await Bun.sleep(10);
  releaseUpload();
  await page.waitForResponse((response) => response.url().includes("name=slow.txt"));
  assert.equal(await page.locator(".composer-attachment").count(), 0);
  await page.evaluate(() => globalThis.__pandaForceDebug.openThread("upload-owner"));
  await page.waitForFunction(() => globalThis.__pandaForceDebug.state.composerAttachments[0]?.status === "ready");
  assert.equal(await page.locator(".composer-attachment-name").textContent(), "slow.txt");
  const submissions = await page.evaluate(() =>
    window.__attachmentCalls.filter((call) => ["turn/start", "turn/steer", "thread/queue/add"].includes(call.method)),
  );
  assert.ok(submissions.length > 0);
  assert.ok(
    submissions.every((call) => !call.params.input.some((item) => item.text?.includes("<panda_session_skills>"))),
    "Unselected skills must stay absent in every normal, queued, steered and retried submission",
  );
  assert.deepEqual(errors, []);
  console.log("Attachment upload, image/file send, queue, steer, recovery, clipboard/drop and draft checks passed.");
} finally {
  await browser?.close();
  await runtime.dispose();
}
