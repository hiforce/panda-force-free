import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
import { openComposerSettings } from "../support/composer-settings.mjs";
import { chooseReasoning } from "../support/reasoning-slider.mjs";

const proof = process.env.PANDA_CREATION_INSPECTOR_PROOF || ".artifacts/creation-inspector-tabs";
await mkdir(proof, { recursive: true });
const app = await createAppFixture({
  applicationCreation: true,
  models: [
    {
      id: "gpt-fixture",
      model: "gpt-fixture",
      isDefault: true,
      displayName: "Fixture model",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
    },
  ],
});
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
    [chromium, 1440, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const mobile = width < 768;
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        locale,
        isMobile: mobile,
        hasTouch: mobile,
      });
      await app.signIn(context);
      await context.addInitScript((lang) => localStorage.setItem("panda-force-locale", lang), locale);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      await page.goto(app.base + "/create");
      await page.locator('.creation-skill-discovery [data-skill-id="software-prd"]:enabled').click();
      await openComposerSettings(page, "model");
      const modelDialog = page.locator("#sessionSettingsDialog[open]");
      await modelDialog.locator('[name="session-runtime-model"]').selectOption("gpt-fixture");
      await chooseReasoning(modelDialog.locator('[name="session-runtime-effort"]'), "high");
      await modelDialog.locator('button[type="submit"]').click();
      await modelDialog.waitFor({ state: "hidden" });
      await page.locator("#prompt").fill("Create a specification for the workspace inspector " + locale);
      const submitted = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/personal/document-creations") && response.request().method() === "POST",
      );
      await page.locator("#sendButton").click();
      const response = await submitted;
      assert.equal(response.status(), 202, await response.text());
      const { task } = await response.json();
      await page.waitForURL("**/creation/" + task.id + "?creationScope=personal");
      const inspector = page.locator("#sessionInspector");
      if (!(await inspector.isVisible())) await page.locator("#sessionInfoButton").click();
      await inspector.waitFor();
      assert.equal(await inspector.evaluate((element) => element.matches(":modal")), mobile);
      const overview = page.locator("#sessionOverviewTab");
      await overview.focus();
      for (const key of ["End", "ArrowRight", "ArrowLeft", "Home"]) {
        await overview.press(key);
        assert.equal(await overview.getAttribute("aria-selected"), "true", key + " must keep the visible tab selected");
        assert(await overview.evaluate((element) => document.activeElement === element));
        assert(await page.locator("#sessionOverview").isVisible());
        assert(!(await page.locator("#sessionToolsView").isVisible()));
      }
      await page.locator("#sessionDomainSections .creation-session-records").waitFor();
      await page.screenshot({ path: join(proof, locale + "-" + width + ".png") });
      console.log(locale + " creation inspector keeps the only available tab selected and in focus");
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
