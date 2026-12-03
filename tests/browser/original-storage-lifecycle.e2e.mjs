import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture(),
  out = process.env.PANDA_ORIGINAL_LIFECYCLE_PROOF || ".artifacts/original-storage-lifecycle",
  results = [];
await mkdir(out, { recursive: true });
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 430, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
        hasTouch: width < 768,
        isMobile: width < 768,
      });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (window === window.top) localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const id = crypto.randomUUID();
      const registered = await context.request.post(app.base + "/api/system/storage-connections", {
        headers: { Origin: app.base },
        data: {
          id,
          name: "Connection " + locale,
          provider: "s3",
          bucket: "retained-draft",
          region: "us-east-1",
          accessKeyId: "fixture-access",
          secretAccessKey: "fixture-secret",
        },
      });
      assert.equal(registered.status(), 200);
      const page = await context.newPage();
      let writes = 0,
        held,
        release,
        uncertain,
        failRefresh = false;
      const exerciseRecovery = locale === "en" || locale === "zh-TW";
      await page.route("**/api/system/storage", async (route) => {
        if (route.request().method() !== "GET") {
          writes++;
          if (exerciseRecovery) {
            uncertain = route.request().postDataJSON();
            return route.fulfill({ status: 502, body: "Fixture gateway response" });
          }
          return route.continue();
        }
        if (failRefresh) {
          failRefresh = false;
          return route.fulfill({ status: 503, body: "Fixture settings refresh failed" });
        }
        if (held) {
          const wait = held;
          await wait;
        }
        await route.continue().catch(() => {});
      });
      await page.route("**/api/system/storage/operations/*", (route) => {
        assert.equal(new URL(route.request().url()).pathname.split("/").at(-1), uncertain.operationId);
        failRefresh = true;
        return route.fulfill({
          json: {
            id: uncertain.operationId,
            state: "not-saved",
            savedRevision: null,
            currentRevision: uncertain.revision,
          },
        });
      });
      const switchPage = async (id) => {
        const back = page
          .locator("#settingsMobileBack:visible, .settings-page:not([hidden]) .settings-mobile-back:visible")
          .first();
        if (await back.isVisible()) await back.click();
        const button = page.locator(`[data-settings-page="${id}"]`);
        if (!(await button.isVisible())) await button.locator("xpath=ancestor::details/summary").click();
        await button.click();
      };
      await page.goto(app.base + "/settings/storage");

      const panel = page.locator(".original-storage-settings"),
        field = (name) => panel.locator(`[data-storage-field="${name}"]`);
      await field("profileId").selectOption(id);
      await panel.locator('[data-storage-kind="slides"]').check();
      held = new Promise((r) => (release = r));
      await panel.locator('[data-storage-action="reload"]').click();
      await switchPage("users");
      release();
      held = null;
      await page.locator("[data-users-notice]").waitFor();
      assert.equal(await page.locator(".original-storage-settings:visible").count(), 0);
      await switchPage("storage");
      await field("profileId").waitFor();
      assert.equal(await field("profileId").inputValue(), id);
      assert(await panel.locator('[data-storage-kind="slides"]').isChecked());
      assert.equal(await panel.locator('[type="password"]').count(), 0);
      assert.equal(writes, 0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: `${out}/${locale}-${width}.png` });
      if (exerciseRecovery) {
        const idle = () =>
          page.waitForFunction(
            () =>
              document.querySelector(".original-storage-settings")?.parentElement?.getAttribute("aria-busy") ===
              "false",
          );
        await panel.locator("[data-storage-save]").click();
        const recovery = panel.locator(".original-storage-recovery");
        await recovery.waitFor({ state: "visible" });
        await idle();
        assert.equal(writes, 1);
        await recovery.locator('[data-storage-action="check"]').click();
        await recovery.waitFor({ state: "hidden" });
        await idle();
        assert.equal(writes, 1);
        assert.equal(await field("profileId").inputValue(), id);
        assert(await panel.locator('[data-storage-kind="slides"]').isChecked());
        assert.equal(await panel.locator("[data-storage-save]").isEnabled(), true);
        const feedback = await panel.locator("[data-storage-inline-notice]").textContent();
        if (locale === "en") {
          assert.match(feedback, /The previous request did not save/);
          assert.match(feedback, /Original storage is temporarily unavailable/);
          assert.equal(await page.locator(":focus").getAttribute("data-storage-save"), "");
        } else {
          assert.match(feedback, /上次要求未儲存/);
          assert.match(feedback, /原始檔儲存暫時無法使用/);
        }
        await page.screenshot({ path: `${out}/${locale}-receipt-${width}.png` });
      }
      results.push({
        locale,
        width,
        draftRetained: true,
        credentialsAbsent: true,
        lateReadIgnored: true,
        writes,
        confirmedNotSaved: exerciseRecovery,
      });
    } finally {
      await browser.close();
    }
  }
  await writeFile(out + "/result.json", JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally {
  await app.dispose();
}
