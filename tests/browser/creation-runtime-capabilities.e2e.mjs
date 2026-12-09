import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture({
  applicationCreation: true,
  startupTimeoutMs: 60000,
  extraEnvironment: ({ dir }) => {
    const settingsFile = join(dir, "qwen-provider.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        creationCapabilityFixture: true,
        modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
      }),
      { mode: 0o600 },
    );
    return {
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-local",
          name: "Qwen Local A800",
          deployment: "container",
          command: new URL("../support/qwen-acp-fixture.mjs", import.meta.url).pathname,
          settingsFile,
        },
      ]),
    };
  },
});
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "zh-CN"],
    [webkit, 390, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 768,
        hasTouch: width < 768,
        locale,
      });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (window === window.top && /^https?:$/.test(location.protocol))
          localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const id = "qwen-local";
      const root = "/api/harness-runtimes";
      async function edit(enable) {
        await page.goto(app.base + "/settings/agent");
        await page.locator('[data-runtime-edit="qwen-local"]').click();
        const form = page.locator(".harness-form");
        const flag = form.locator('[name="creationEnabled"]');
        assert.equal(await flag.isChecked(), !enable);
        await flag.setChecked(enable);
        await form.locator('[name="creationImageUnderstanding"]').setChecked(false);
        const saved = page.waitForResponse(
          (response) => response.url().endsWith(root + "/" + id) && response.request().method() === "PATCH",
        );
        await form.locator('button[type="submit"]').click();
        assert.equal((await saved).status(), 200);
        await page.locator('[data-runtime-edit="qwen-local"]').waitFor();
        const current = (await (await context.request.get(app.base + root)).json()).runtimes.find((r) => r.id === id);
        assert.equal(current.creationEnabled, enable);
        assert.equal(current.creationImageUnderstanding, false);
        assert.equal(current.enabled, true);
      }
      await edit(true);
      await page.goto(app.base + "/create");
      await page.locator(".creation-entry-composer #prompt").waitFor();
      await page.locator("#harnessButton").click();
      const choice = page.locator('[data-harness-select="qwen-local"]');
      await choice.click();
      await page.waitForFunction(() =>
        document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
      );
      const nav = page.locator(
        width < 768
          ? '.workbench-mobile-nav [data-route="create"]'
          : '.workbench-primary-navigation [data-route="create"]',
      );
      const prompt = page.locator("#prompt");
      await prompt.fill("Previous creation draft.");
      await nav.click();
      assert.equal(await prompt.inputValue(), "");
      await prompt.fill("Preserve me on history navigation.");
      await page.locator("[data-creation-history]").click();
      await page.goBack();
      await page.locator(".creation-entry-composer #prompt").waitFor();
      assert.equal(await prompt.inputValue(), "Preserve me on history navigation.");
      await nav.click();
      assert.equal(await prompt.inputValue(), "");
      await edit(false);
      await page.goto(app.base + "/create");
      await page.locator("#harnessButton").click();
      await page.locator("[data-harness-select]").first().waitFor();
      assert.equal(await page.locator('[data-harness-select="qwen-local"]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
      await context.close();
      console.log(locale, width, "creation opt-in, picker, opt-out and explicit fresh draft passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
