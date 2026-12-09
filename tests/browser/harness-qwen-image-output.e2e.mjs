import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const out = ".artifacts/harness-qwen-image-output";
await mkdir(out, { recursive: true });
const fixture = await createAppFixture({
  startupTimeoutMs: 60000,
  extraEnvironment: ({ dir }) => {
    const settingsFile = join(dir, "qwen-drawing-settings.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        drawingFixture: true,
        modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
      }),
      { mode: 0o600 },
    );
    return {
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-drawing",
          name: "Qwen Code",
          command: new URL("../support/qwen-acp-fixture.mjs", import.meta.url).pathname,
          settingsFile,
        },
      ]),
    };
  },
});
const records = [];
try {
  for (const [engine, width, locale, prompt] of [
    [chromium, 1440, "en", "Draw a picture of Greek history"],
    [webkit, 430, "zh-CN", "你能画一张图片吗？希腊历史介绍"],
    [webkit, 390, "zh-HK", "你能畫一張圖片嗎？希臘歷史"],
    [webkit, 320, "zh-TW", "請畫一張圖片介紹希臘歷史"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 768,
        hasTouch: width < 768,
      });
      await fixture.signIn(context);
      await context.addInitScript((locale) => {
        if (location.protocol.startsWith("http")) localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(fixture.base + "/new");
      await page.locator("#harnessButton").click();
      await page.locator('[data-harness-select="qwen-drawing"]').click();
      await page.waitForFunction(() =>
        document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
      );
      await page.locator("#prompt").fill(prompt);
      await page.locator("#sendButton").click();
      const image = page.locator("#conversation button.message-image-button img").last();
      await image.waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll("#conversation .message-image")].some((img) => img.naturalWidth > 0),
      );
      await page.waitForFunction(
        () => globalThis.__pandaForceDebug.state.active?.turns?.at(-1)?.status === "completed",
      );
      const src = await image.getAttribute("src"),
        path = new URL(src, fixture.base).searchParams.get("path");
      assert(path.endsWith("/greek-history.png"));
      const svg = page.locator('#conversation a[data-file-reference$="greek-history.svg"]');
      assert.equal(await svg.count(), 1);
      await page.screenshot({ path: out + "/conversation-" + locale + ".png", scale: "css" });
      await image.locator("..").click();
      await page.locator("#imageViewer[open]").waitFor();
      await page.waitForFunction(() => document.querySelector("#imageViewerImage").naturalWidth > 0);
      const href = await page.locator("#imageViewerDownload").getAttribute("href");
      const response = await context.request.get(fixture.base + href);
      assert.equal(response.status(), 200);
      assert(Buffer.from(await response.body()).equals(readFileSync(path)));
      const download = page.waitForEvent("download");
      await page.locator("#imageViewerDownload").click();
      assert.equal((await download).suggestedFilename(), "greek-history.png");
      await page.locator("#closeImageViewer").click();
      await page.reload();
      await image.waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll("#conversation .message-image")].some((img) => img.naturalWidth > 0),
      );
      await page.waitForFunction(
        () => globalThis.__pandaForceDebug.state.active?.turns?.at(-1)?.status === "completed",
      );
      assert.equal(await svg.count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
      records.push({
        locale,
        width,
        previewBeforeRefresh: true,
        downloadVerified: true,
        refresh: true,
        statusComplete: true,
      });
      console.log("Qwen native-file output:", locale, width);
      await context.close();
    } finally {
      await browser.close();
    }
  }
  await writeFile(join(out, "result.json"), JSON.stringify({ passed: true, records }, null, 2));
} finally {
  await fixture.dispose();
}
