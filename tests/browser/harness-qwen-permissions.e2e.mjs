import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const out = process.env.PANDA_FORCE_QWEN_PERMISSION_PROOF || ".artifacts/harness-qwen-permissions";
await mkdir(out, { recursive: true });
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  completedTurnNotifications: true,
  extraEnvironment: ({ dir }) => {
    const settingsFile = join(dir, "qwen-permissions.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        permissionFixture: true,
        modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
      }),
      { mode: 0o600 },
    );
    return {
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-permissions",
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
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        isMobile: width < 768,
        hasTouch: width < 768,
      });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (/^https?:$/.test(location.protocol)) {
          localStorage.setItem("panda-force-locale", locale);
          localStorage.setItem("panda-force-permission-full-access", "true");
        }
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const permissionRow = page.locator('[data-composer-setting="permissions"]');
      const open = async () => {
        await page.locator("#composerSettingsButton").click();
        await permissionRow.click();
      };
      const radio = (mode) => page.locator(`input[name="session-permission"][value="${mode}"]`);
      const choose = async (mode) => {
        await open();
        await radio(mode).check();
        await page.locator('#sessionSettingsForm button[type="submit"]').click();
      };
      const send = async (text) => {
        await page.locator("#prompt").fill(text);
        await page.locator("#sendButton").click();
      };
      const confirm = page.locator("#fullAccessDialog");
      await page.goto(app.base + "/new");
      await page.locator("#harnessButton").click();
      await page.locator('[data-harness-select="qwen-permissions"]').click();
      await page.waitForFunction(() =>
        document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
      );
      await choose("full-access");
      await confirm.waitFor({ state: "visible" });
      await page.screenshot({ path: `${out}/confirm-${locale}-${width}.png`, scale: "css" });
      await confirm.locator('[value="cancel"]').click();
      await open();
      assert(await radio("ask").isChecked());
      await page.locator("[data-settings-dismiss]").first().click();
      await choose("full-access");
      await confirm.waitFor({ state: "visible" });
      await page.locator("#confirmFullAccess").click();
      await send("Report the configured fixture permission");
      await page.locator("#conversation").getByText("Qwen mode: yolo", { exact: true }).waitFor();
      const conversations = (await (await context.request.get(app.base + "/api/personal/harness/conversations")).json())
        .conversations;
      const id = conversations.sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
      const snapshot = async () =>
        (await context.request.get(app.base + "/api/personal/harness/conversations/" + id)).json();
      await waitFor(async () => !(await snapshot()).conversation.activeRunId);
      assert.equal((await snapshot()).conversation.permissionMode, "full-access");
      await page.reload();
      await page.waitForFunction(() =>
        document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
      );
      await open();
      assert(await radio("full-access").isChecked());
      assert(!((await page.locator("#sessionSettingsForm").textContent()) ?? "").includes("Claude"));
      await page.screenshot({ path: `${out}/settings-${locale}-${width}.png`, scale: "css" });
      await page.locator("[data-settings-dismiss]").first().click();
      await send("Report the resumed fixture permission");
      await waitFor(async () => {
        const value = await snapshot();
        return (
          !value.conversation.activeRunId && value.messages.filter((m) => m.text === "Qwen mode: yolo").length === 2
        );
      });
      await choose("ask");
      await waitFor(async () => (await snapshot()).conversation.permissionMode === "ask");
      await send("Report the restored fixture permission");
      await page.locator("#conversation").getByText("Qwen mode: default", { exact: true }).waitFor();
      await waitFor(async () => !(await snapshot()).conversation.activeRunId);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
      records.push({ locale, width, cancelled: true, confirmed: true, restoredAfterReload: true, reverted: true });
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
await writeFile(`${out}/result.json`, JSON.stringify({ passed: true, records }, null, 2));
