import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
import { openComposerSettings } from "../support/composer-settings.mjs";

const out = ".artifacts/session-permission-ownership";
await mkdir(out, { recursive: true });
const app = await createAppFixture();
const evidence = [];
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
  ]) {
    const browser = await engine.launch();
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      isMobile: engine === webkit,
      hasTouch: engine === webkit,
      locale,
    });
    try {
      await context.addInitScript((language) => {
        if (/^https?:$/.test(location.protocol)) localStorage.setItem("panda-force-locale", language);
      }, locale);
      await app.signIn(context);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(7500);
      await page.goto(app.base + "/new");
      await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.connected);
      const policyIdentity = await page.evaluate(() => {
        const debug = globalThis.__pandaForceDebug;
        debug.mutations.set("permissionMode", "constructor");
        const initialMode = debug.selectedPermission().mode;
        const storedMode = localStorage.getItem("panda-force-permission-mode");
        debug.setPermissionProfiles([
          { id: "common.askForApproval", description: "Fixture profile" },
          { id: "managed-blocked", allowed: false },
        ]);
        debug.setPermissionMode("profile:common.askForApproval");
        const profileName = document.querySelector("#modeButton .control-label")?.textContent;
        const settingsName = document.querySelector("#settingsPermissionValue")?.textContent;
        const wirePolicy = debug.permissionThreadPolicy();
        debug.setPermissionMode("profile:managed-blocked");
        const blockedKeptSelection = debug.selectedPermission().mode;
        debug.setPermissionMode("default");
        debug.setPermissionVisibility("fullAccess", true);
        return { initialMode, storedMode, profileName, settingsName, wirePolicy, blockedKeptSelection };
      });
      assert.deepEqual(policyIdentity, {
        initialMode: "default",
        storedMode: "default",
        profileName: "common.askForApproval",
        settingsName: "common.askForApproval",
        wirePolicy: { permissions: "common.askForApproval" },
        blockedKeptSelection: "profile:common.askForApproval",
      });
      const dialog = page.locator("#fullAccessDialog");
      const open = async () => {
        await openComposerSettings(page, "permissions");
        await page.locator('#permissionOptions [data-permission-mode="full-access"]').click();
        await dialog.waitFor({ state: "visible" });
      };
      const mode = () => page.evaluate(() => globalThis.__pandaForceDebug.state.permissionMode);
      await open();
      await page.screenshot({ path: `${out}/confirmation-${width}.png` });
      const originalProject = await page.evaluate(() => {
        const debug = globalThis.__pandaForceDebug;
        const previous = debug.state.newSessionProjectId;
        debug.mutations.set("newSessionProjectId", "different-fixture-project");
        return previous;
      });
      await page.locator("#confirmFullAccess").click();
      assert.equal(await mode(), "default");
      await page.evaluate(
        (project) => globalThis.__pandaForceDebug.mutations.set("newSessionProjectId", project),
        originalProject,
      );
      await open();
      await page.evaluate(() => globalThis.__pandaForceDebug.setPermissionVisibility("fullAccess", false));
      await page.locator("#confirmFullAccess").click();
      assert.equal(await mode(), "default");
      await page.evaluate(() => globalThis.__pandaForceDebug.setPermissionVisibility("fullAccess", true));
      await open();
      await dialog.locator('[value="cancel"]').click();
      assert.equal(await mode(), "default");
      await open();
      await page.locator("#confirmFullAccess").click();
      assert.equal(await mode(), "full-access");
      assert.deepEqual(await page.evaluate(() => globalThis.__pandaForceDebug.permissionTurnPolicy("/fixture")), {
        permissions: null,
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      });
      assert.deepEqual(errors, []);
      evidence.push({
        width,
        locale,
        policyIdentity: true,
        exactProfileId: true,
        revokedDuringConfirmation: true,
        changedProjectDuringConfirmation: true,
      });
    } finally {
      await context.close();
      await browser.close();
    }
  }
  console.log(JSON.stringify(evidence));
} finally {
  await app.dispose();
}
