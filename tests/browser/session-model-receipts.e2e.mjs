import assert from "node:assert/strict";
import { chromium, devices, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
import { fillComposer, openComposerSettings, selectSessionModel } from "../support/composer-settings.mjs";

const app = await createAppFixture({
  models: [
    {
      id: "gpt-fixture",
      model: "gpt-fixture",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
    },
    {
      id: "gpt-other",
      model: "gpt-other",
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: [{ reasoningEffort: "high" }],
    },
    { id: "gpt-without-effort", model: "gpt-without-effort", supportedReasoningEfforts: [] },
  ],
});

async function verifyModelReceipt(browser, mobile) {
  const context = await browser.newContext(mobile ? devices["iPhone 13"] : { viewport: { width: 1440, height: 900 } });
  try {
    await app.signIn(context);
    const page = await context.newPage();
    await page.goto(app.base + "/task/old-alpha");
    await page.waitForFunction(
      () =>
        globalThis.__pandaForceDebug?.state.active?.id === "old-alpha" &&
        globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready",
    );
    await page.evaluate(() => {
      const debug = globalThis.__pandaForceDebug;
      if (debug.state.ws) debug.state.ws.onmessage = null;
      debug.state.events?.close();
      debug.mutations.set("transport", "sse");
      const fetchRpc = window.fetch;
      window.fetch = (resource, options) => {
        if (new URL(typeof resource === "string" ? resource : resource.url, location.href).pathname === "/api/rpc") {
          const call = JSON.parse(options.body);
          if (call.method === "turn/start" && call.params.threadId === "old-alpha") {
            window.capturedTurnStart = call.params;
            return new Promise((resolve) => {
              window.confirmTurnStart = () =>
                resolve(
                  Response.json({
                    type: "rpc/result",
                    id: call.id,
                    result: { turn: { id: "held-turn", status: "inProgress", items: [] } },
                  }),
                );
            });
          }
        }
        return fetchRpc(resource, options);
      };
      debug.mutations.set("selectedModel", "gpt-fixture");
      debug.renderModels();
    });

    await fillComposer(page, "Hold the acknowledgement for the first session");
    assert.equal(await page.locator("#effortSelect").inputValue(), "medium");
    await openComposerSettings(page, "model");
    await selectSessionModel(page, "gpt-without-effort");
    await page.locator('#sessionSettingsForm button[type="submit"]').click();
    await page.locator("#sessionSettingsDialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#effortSelect").inputValue(), "");
    const readDraft = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem("panda-force-session-model-cache") || "{}")["old-alpha"]);
    assert.deepEqual(await readDraft(), { model: "gpt-without-effort", effort: "" });
    await page.locator("#composer").evaluate((form) => form.requestSubmit());
    await page.waitForFunction(() => window.confirmTurnStart);
    const sent = await page.evaluate(() => window.capturedTurnStart);
    assert.equal(sent.model, "gpt-without-effort");
    assert.equal(sent.effort, "");

    await page.evaluate(() => globalThis.__pandaForceDebug.openThread("old-beta"));
    await page.waitForFunction(() => globalThis.__pandaForceDebug.state.active?.id === "old-beta");
    const previous = await page.evaluate(() => {
      const debug = globalThis.__pandaForceDebug;
      debug.mutations.set("selectedModel", "gpt-other");
      const select = document.querySelector("#effortSelect");
      select.replaceChildren(new Option("High", "high", true, true));
      return debug.state.sessionSettings.get("old-beta") ?? null;
    });
    const echo = (threadId) =>
      page.evaluate(
        ({ threadId, sent }) => {
          globalThis.__pandaForceDebug.notify("item/completed", {
            threadId,
            // Older native payloads can supply the client receipt before assigning a turn ID.
            item: { id: "held-user", type: "userMessage", clientId: sent.clientUserMessageId, content: sent.input },
          });
        },
        { threadId, sent },
      );
    await echo("old-beta");
    assert.deepEqual(
      await page.evaluate(() => globalThis.__pandaForceDebug.state.sessionSettings.get("old-beta") ?? null),
      previous,
      "A matching client ID in another session must leave its preferences alone",
    );

    await echo("old-alpha");
    assert.deepEqual(
      await page.evaluate(() => {
        const { model, effort, runtimeContext } =
          globalThis.__pandaForceDebug.state.sessionSettings.get("old-alpha") ?? {};
        return { model, effort, runtimeContext };
      }),
      { model: sent.model, effort: sent.effort, runtimeContext: "codex" },
    );
    assert.equal(await readDraft(), undefined, "Confirmation must clear the saved selection for that request");

    await page.evaluate(() => {
      const debug = globalThis.__pandaForceDebug;
      debug.mutations.collection("sessionSettings").set("old-alpha", {
        model: "gpt-other",
        effort: "high",
        runtimeContext: "codex",
        source: "user",
      });
      window.confirmTurnStart();
    });
    await page.evaluate(() => globalThis.__pandaForceDebug.openThread("old-alpha"));
    await page.locator('.user-turn[data-delivery="sent"]').waitFor({ state: "attached" });
    assert.equal(
      await page.evaluate(() => globalThis.__pandaForceDebug.state.sessionSettings.get("old-alpha")?.model),
      "gpt-other",
    );
    console.log(JSON.stringify({ mobile, ownerChecked: true, echoBeforeAck: true, newChoiceRetained: true }));
  } finally {
    await context.close();
  }
}

try {
  for (const [engine, mobile] of [
    [chromium, false],
    [webkit, true],
  ]) {
    const browser = await engine.launch();
    try {
      await verifyModelReceipt(browser, mobile);
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
