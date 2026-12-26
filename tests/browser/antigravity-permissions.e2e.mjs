import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const app = await createAppFixture({
  extraEnvironment: ({ dir }) => {
    const home = join(dir, "agy-account");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "signed-in"), "");
    return {
      PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES: JSON.stringify([
        {
          id: "agy-draft",
          name: "Antigravity",
          command: new URL("../support/antigravity-acp-fixture.mjs", import.meta.url).pathname,
          accountHome: home,
        },
      ]),
    };
  },
});
try {
  for (const width of [1440, 390]) {
    const browser = await (width === 1440 ? chromium : webkit).launch();
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      locale: "zh-CN",
      isMobile: width < 768,
      hasTouch: width < 768,
    });
    try {
      await app.signIn(context);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const permissionRow = page.locator('[data-composer-setting="permissions"]');
      const open = async () => {
        await page.locator("#composerSettingsButton").click();
        await permissionRow.waitFor();
        await waitFor(async () => !(await permissionRow.isDisabled()));
        assert.equal(await permissionRow.isDisabled(), false);
        await permissionRow.click();
      };
      const choose = async (mode) => {
        await open();
        await page.locator(`input[name="session-permission"][value="${mode}"]`).check();
        await page.locator('#sessionSettingsForm button[type="submit"]').click();
      };
      const snapshot = async (id) =>
        (await context.request.get(app.base + "/api/personal/harness/conversations/" + id)).json();
      const send = async (text) => {
        await page.locator("#prompt").fill(text);
        await page.locator("#sendButton").click();
      };

      const select = async () => {
        await page.goto(app.base + "/new");
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
        await page.locator("#harnessButton").click();
        await page.locator('[data-harness-select="agy-draft"]').click();
        await page.waitForFunction(() =>
          document.querySelector("#composerSettingModel")?.textContent?.includes("Gemini Fixture"),
        );
      };
      const assertAsk = async () => {
        await open();
        assert(await page.locator('input[name="session-permission"][value="ask"]').isChecked());
        await page.locator("[data-settings-dismiss]").first().click();
      };
      await select();
      await assertAsk();
      await choose("full-access");
      await page.locator('#fullAccessDialog [value="cancel"]').click();
      await assertAsk();
      await choose("full-access");
      await page.locator("#confirmFullAccess").click();
      await send("antigravity.approval");
      await page.locator("#conversation").getByText("Fixture approval received.", { exact: true }).waitFor();
      const conversations = (await (await context.request.get(app.base + "/api/personal/harness/conversations")).json())
        .conversations;
      const id = conversations.sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
      await waitFor(async () => !(await snapshot(id)).conversation.activeRunId);
      assert.equal((await snapshot(id)).conversation.permissionMode, "full-access");
      await choose("ask");
      await waitFor(async () => (await snapshot(id)).conversation.permissionMode === "ask");
      await select();
      await assertAsk();
      console.log(width, "Antigravity confirmed, sent, restored ask and verified new session");
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
