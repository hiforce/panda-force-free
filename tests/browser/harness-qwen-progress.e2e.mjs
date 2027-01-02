import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const out = process.env.PANDA_FORCE_QWEN_PROGRESS_PROOF || ".artifacts/harness-qwen-progress";
await mkdir(out, { recursive: true });
const records = [];
for (const [engine, width, locale, thinking] of [
  [chromium, 1440, "en", "Thinking"],
  [webkit, 390, "zh-CN", "思考中"],
]) {
  let progressDirectory;
  const app = await createAppFixture({
    startupTimeoutMs: 60000,
    extraEnvironment: ({ dir }) => {
      progressDirectory = join(dir, "qwen-progress-fixture");
      mkdirSync(progressDirectory, { recursive: true });
      const settingsFile = join(dir, "qwen-settings.json");
      writeFileSync(
        settingsFile,
        JSON.stringify({
          progressDirectory,
          usageFixture: true,
          steeringFixture: "Qwen steering fixture",
          modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
        }),
        { mode: 0o600 },
      );
      return {
        PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
          {
            id: "qwen-progress",
            name: "Qwen Code",
            command: new URL("../support/qwen-acp-fixture.mjs", import.meta.url).pathname,
            settingsFile,
          },
        ]),
      };
    },
  });
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      isMobile: width < 768,
      hasTouch: width < 768,
    });
    await app.signIn(context);
    await context.addInitScript((locale) => {
      if (window === window.top && /^https?:$/.test(location.protocol))
        localStorage.setItem("panda-force-locale", locale);
    }, locale);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(app.base + "/new");
    await page.locator("#harnessButton").click();
    await page.locator('[data-harness-select="qwen-progress"]').click();
    await page.waitForFunction(() =>
      document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
    );
    await page.locator("#prompt").fill("Show the provider's visible reasoning and finish.");
    await page.locator("#sendButton").press("Enter");
    const active = page.locator("#conversation .reasoning-activity.active");
    const text = page.locator('#conversation .activity-output[data-output-kind="reasoning"]');
    await active.locator(".activity-name").filter({ hasText: thinking }).waitFor();
    await text.filter({ hasText: "Model reasoning fixture" }).waitFor({ state: "visible" });
    assert.equal(await page.getByText("Qwen reply", { exact: true }).count(), 0);
    await writeFile(join(progressDirectory, "continue"), "");
    await text.filter({ hasText: "Model reasoning fixture — more reasoning" }).waitFor({ state: "visible" });
    await page.reload();
    await active.waitFor();
    await text.filter({ hasText: "Model reasoning fixture — more reasoning" }).waitFor({ state: "visible" });
    await page.screenshot({ path: `${out}/thinking-${locale}-${width}.png`, scale: "css" });
    await writeFile(join(progressDirectory, "answer"), "");
    await page.getByText("Qwen reply", { exact: true }).waitFor();
    await waitFor(async () => (await active.count()) === 0);
    // The completed placeholder remains hidden so that delayed deltas can settle the same ID.
    const settled = page.locator("#conversation .reasoning-activity.settled:visible");
    await settled.waitFor();
    assert.equal(await settled.count(), 1);
    await settled.click();
    await text.filter({ hasText: "Model reasoning fixture — more reasoning" }).waitFor({ state: "visible" });
    await page.screenshot({ path: `${out}/expanded-${locale}-${width}.png`, scale: "css" });
    await page.waitForFunction(
      () => document.querySelector("#sessionUsageView .session-usage-total strong")?.getAttribute("title") === "330",
    );
    await page.reload();
    await page.waitForFunction(
      () => document.querySelector("#sessionUsageView .session-usage-total strong")?.getAttribute("title") === "330",
    );
    const usageButton =
      width < 768
        ? page.locator('#sessionMobileSummary [data-session-action="usage"]')
        : page.locator('#sessionInspector [data-session-action="usage"]');
    if (width >= 768 && !(await usageButton.isVisible())) await page.locator("#sessionInfoButton").click();
    await usageButton.click();
    const detail = await page.locator("#sessionUsageDialogContent").innerText();
    assert.match(detail, /300/);
    assert.match(detail, /30/);
    await page.screenshot({ path: `${out}/usage-${locale}-${width}.png`, scale: "css" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    const collection = app.base + "/api/personal/harness/conversations";
    const created = await context.request.post(collection, {
      headers: { Origin: app.base },
      data: { runtimeId: "qwen-progress" },
    });
    assert.equal(created.status(), 201, await created.text());
    const { conversation } = await created.json();
    const path = collection + "/" + conversation.id;
    await page.goto(app.base + "/task/" + encodeURIComponent("harness:" + conversation.id));
    await page.locator("#prompt").fill("Qwen steering fixture");
    await page.locator("#sendButton").click();
    const run = await waitFor(async () => {
      const current = await (await context.request.get(path)).json();
      return current.canSteer && current.run;
    });
    const supplement = "Adjust the original answer";
    await page.locator("#prompt").fill(supplement);
    const steer = page.locator('#sendButton[data-submit-mode="steer"]:enabled');
    await steer.waitFor();
    await page.screenshot({ path: `${out}/steer-${locale}-${width}.png`, scale: "css" });
    const receiptPromise = page.waitForResponse((response) => response.url() === path + "/steer");
    if (width < 768) await steer.tap();
    else await page.locator("#prompt").press("Enter");
    const receipt = await receiptPromise;
    assert.equal(receipt.status(), 201, await receipt.text());
    assert.equal((await receipt.json()).runId, run.id);
    const done = await waitFor(async () => {
      const current = await (await context.request.get(path)).json();
      return current.run?.status === "complete" && current;
    });
    assert.deepEqual(
      done.messages.filter((message) => message.steered).map(({ text, runId }) => [text, runId]),
      [[receipt.request().postDataJSON().text, run.id]],
    );
    await page.reload();
    await page.locator("#conversation").getByText(supplement, { exact: true }).waitFor();
    assert.equal(await page.locator("#conversation").getByText(supplement, { exact: true }).count(), 1);
    await page
      .locator("#conversation")
      .getByText("Applied: " + supplement, { exact: true })
      .waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: `${out}/steered-${locale}-${width}.png`, scale: "css" });
    assert.deepEqual(errors, []);
    records.push({
      locale,
      width,
      visibleDuringThinking: true,
      continuedDelta: true,
      reload: true,
      expandedAfterCompletion: true,
      measuredUsageAndReload: true,
      steeringSameRunAndReload: true,
    });
  } finally {
    await browser.close();
    await app.dispose();
  }
}
await writeFile(`${out}/result.json`, JSON.stringify({ passed: true, records }, null, 2));
