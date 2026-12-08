import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SQLiteLocalUsers } from "../../src/server/auth/users/sqlite.js";
import { createStoredPassword } from "../../src/server/auth/security.js";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
import { runtimeCreationPath } from "../../src/shared/harness/runtime-creation.js";

const output = ".artifacts/settings-shell-runtime";
await mkdir(output, { recursive: true });
const secondAccount = { username: "alternate-admin@example.test", password: "fixture-access-only" };
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  async prepareState({ stateRoot }) {
    const users = new SQLiteLocalUsers(join(stateRoot, "data", "users.sqlite"));
    const now = Date.now();
    try {
      users.create({
        id: randomUUID(),
        username: secondAccount.username,
        role: "admin",
        enabled: true,
        password: createStoredPassword(secondAccount.password),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
    } finally {
      users.close();
    }
  },
});
const catalog = {
  revision: 1,
  defaultRuntimeId: "runtime-a",
  profiles: [{ id: "profile", name: "Fixture profile", kind: "codex", deployment: "local" }],
  canManage: true,
  runtimes: ["runtime-a", "runtime-b"].map((id, index) => ({
    id,
    name: index ? "Fixture B" : "Fixture A",
    profileId: "profile",
    enabled: true,
    botEnabled: true,
    revision: 1,
    status: "ready",
    kind: "codex",
    deployment: "local",
    access: "administrators",
    isDefault: index === 0,
    defaultModel: null,
    defaultEffort: null,
    models: [],
    capabilities: null,
    createdAt: 1,
    updatedAt: 1,
  })),
};

try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
  ]) {
    const browser = await engine.launch({ headless: true, ...(engine === chromium ? { args: ["--no-sandbox"] } : {}) });
    let releaseFirst = () => {},
      releaseSecond = () => {};
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale });
      await app.signIn(context);
      await context.addInitScript((code) => {
        if (window === window.top && /^https?:/.test(location.protocol))
          localStorage.setItem("panda-force-locale", code);
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(app.base + "/settings/account");
      const dialog = page.locator("#settingsDialog");
      await dialog.locator('[data-settings-content="profile"]').waitFor({ state: "visible" });
      await page.waitForFunction((code) => document.documentElement.lang === code, locale);
      const navigate = (path) =>
        page.evaluate((destination) => {
          history.pushState({}, "", destination);
          dispatchEvent(new PopStateEvent("popstate"));
        }, path);
      await navigate("/settings/general-settings");
      const search = dialog.locator("#settingsSearch");
      await search.fill(locale === "en" ? "notifications" : "通知");
      await dialog.locator('[data-preferences-result="notifications"]').click();
      assert.equal(
        await dialog
          .locator('[data-preference-section="notifications"] h2')
          .evaluate((heading) => heading === document.activeElement),
        true,
      );
      await page.screenshot({ path: `${output}/preferences-${width}.png` });
      if (width < 700) {
        await dialog.locator("#settingsMobileBack").click();
        await page.waitForFunction(() => document.getElementById("settingsSearch") === document.activeElement);
        assert.equal(await search.evaluate((input) => input === document.activeElement), true);
      }
      await search.press("Escape");
      assert.equal(await search.inputValue(), "");
      assert.equal(await dialog.evaluate((element) => element.open), true);

      let failCatalog = true;
      await page.route("**/api/harness-runtimes", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (failCatalog) {
          failCatalog = false;
          return route.fulfill({ status: 503, json: { code: "unavailable", messageId: "harness.errorUnavailable" } });
        }
        await route.fulfill({ json: catalog });
      });
      const commands = [];
      let firstSeen, secondSeen;
      const first = new Promise((resolve) => {
        firstSeen = resolve;
      });
      const second = new Promise((resolve) => {
        secondSeen = resolve;
      });
      const firstGate = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      const secondGate = new Promise((resolve) => {
        releaseSecond = resolve;
      });
      await page.route("**/api/harness-runtimes/*/ping", async (route) => {
        const runtimeId = new URL(route.request().url()).pathname.split("/").at(-2);
        const request = route.request().postDataJSON();
        commands.push({ runtimeId, requestId: request.requestId });
        if (commands.length === 1) {
          firstSeen();
          await firstGate;
        } else if (commands.length === 2) {
          secondSeen();
          await secondGate;
          return route.abort("failed");
        }
        await route.fulfill({
          json: {
            ...request,
            runtimeId,
            status: "complete",
            reply: `Reply from ${runtimeId}`,
            model: null,
            elapsedMs: 120,
          },
        });
      });
      const ping = (id) => dialog.locator(`[data-harness-ping="${id}"]`);
      await navigate("/settings/agent");
      await dialog.locator("[data-harness-retry]").click();
      await ping("runtime-a").press("Enter");
      await first;
      await navigate("/settings/general-settings");
      await navigate("/settings/agent");
      await ping("runtime-b").click();
      await second;
      const oldResponse = page.waitForResponse((response) => response.url().endsWith("/runtime-a/ping"));
      releaseFirst();
      await oldResponse;
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => {
              document.documentElement.setAttribute("lang", document.documentElement.lang);
              requestAnimationFrame(resolve);
            }),
          ),
      );
      assert.match(await ping("runtime-b").textContent(), locale === "en" ? /Sending/ : /正在发送/);
      assert.equal(await ping("runtime-b").isDisabled(), true);
      releaseSecond();
      await page.waitForFunction(
        ({ text }) => document.querySelector('[data-harness-ping="runtime-b"]')?.textContent === text,
        { text: locale === "en" ? "Get test result" : "获取测试结果" },
      );
      await ping("runtime-b").click();
      await dialog.getByText("Reply from runtime-b", { exact: true }).waitFor();
      assert.equal(commands.length, 3);
      assert.equal(commands[1].requestId, commands[2].requestId);
      assert.equal(await ping("runtime-b").evaluate((element) => element === document.activeElement), true);
      await page.screenshot({ path: `${output}/diagnostics-${width}.png` });

      let deletes = 0;
      await page.route("**/api/harness-runtimes/runtime-b", async (route) => {
        if (route.request().method() === "DELETE") deletes++;
        await route.abort();
      });
      await dialog.locator('[data-runtime-id="runtime-b"]').click();
      const name = dialog.locator('input[name="runtimeName"]');
      await name.fill("Retained draft");
      await dialog.locator("[data-harness-remove]").click();
      const confirmation = page.locator("dialog.confirmation-dialog");
      await confirmation.waitFor({ state: "visible" });
      await navigate("/settings/general-settings");
      await confirmation.waitFor({ state: "hidden" });
      await navigate("/settings/agent");
      await name.waitFor();
      assert.equal(await name.inputValue(), "Retained draft");
      assert.equal(deletes, 0);
      const bounds = await dialog.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      // The previous entry is another settings page; the explicit application destination must win.
      await page.evaluate(() =>
        history.replaceState(
          { pandaForceSettings: true, codexSettingsReturnPath: "/projects?settings-return=1#return" },
          "",
          location.href,
        ),
      );
      if (width < 700 && !(await dialog.locator("#closeSettingsNav").isVisible()))
        await dialog.locator(".settings-mobile-back:visible").first().click();
      await dialog.locator("#closeSettingsNav").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(new URL(page.url()).pathname, "/projects");
      assert.equal(new URL(page.url()).search, "?settings-return=1");
      assert.equal(new URL(page.url()).hash, "#return");
      // Direct-entry settings and stale settings return markers still have a working exit.
      await navigate("/settings/agent");
      if (width < 700 && !(await dialog.locator("#closeSettingsNav").isVisible()))
        await dialog.locator(".settings-mobile-back:visible").first().click();
      await dialog.locator("#closeSettingsNav").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(new URL(page.url()).pathname, "/workspace");

      await page.unroute("**/api/harness-runtimes");
      await page.unroute("**/api/harness-runtimes/runtime-b");
      await navigate("/settings/agent");
      await dialog.locator("[data-harness-add]").click();
      const runtimeName = `Setup fixture ${width}`;
      const mutation = (method, path) =>
        page.waitForResponse(
          (response) => response.request().method() === method && new URL(response.url()).pathname === path,
        );
      const save = dialog.locator('.harness-form button[type="submit"]');
      await name.fill("   ");
      const rejecting = mutation("POST", runtimeCreationPath);
      await save.click();
      assert.equal((await rejecting).status(), 400);
      await dialog.locator(".harness-feedback").waitFor();
      assert.equal(await name.isEnabled(), true);
      await name.fill(runtimeName);
      let lostReceipt, frozen;
      let mismatched = false;
      await page.route(`**${runtimeCreationPath}`, async (route) => {
        if (frozen) {
          if (mismatched) return route.continue();
          mismatched = true;
          const response = await route.fetch({ postData: { ...frozen, name: "Changed request fixture" } });
          assert.equal(response.status(), 409);
          assert.equal((await response.json()).code, "creationRequestConflict");
          return route.fulfill({ response });
        }
        frozen = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 201, await response.text());
        lostReceipt = (await response.json()).receipt;
        await route.abort("failed");
      });
      await save.click();
      await dialog.getByText(locale === "en" ? "Retry creation" : "重试创建", { exact: true }).waitFor();
      assert.ok(lostReceipt);
      await page.reload();
      await name.waitFor();
      assert.equal(await name.inputValue(), runtimeName);
      assert.equal(await name.isDisabled(), true);
      assert.equal(await dialog.locator(`[data-runtime-id="${lostReceipt.runtimeId}"]`).count(), 0);
      await page.screenshot({ path: `${output}/creation-recovery-${width}.png` });
      const conflict = mutation("POST", runtimeCreationPath);
      await save.click();
      assert.equal((await conflict).status(), 409);
      await dialog.locator(".harness-feedback").waitFor();
      assert.equal(await name.isDisabled(), true);

      const alternate = await context.request.post(`${app.base}/api/auth/login`, {
        data: secondAccount,
        headers: { Origin: app.base },
      });
      assert.equal(alternate.status(), 200, await alternate.text());
      const wrongAccount = mutation("POST", runtimeCreationPath);
      await save.click();
      const refused = await wrongAccount;
      assert.equal(refused.status(), 403, await refused.text());
      assert.equal((await refused.json()).code, "creationAccountChanged");
      assert.deepEqual(refused.request().postDataJSON(), frozen);
      const alternateCatalog = await (await context.request.get(`${app.base}/api/harness-runtimes`)).json();
      assert.notEqual(alternateCatalog.creationScope, frozen.scope);
      assert.equal(alternateCatalog.runtimes.filter((entry) => entry.name === runtimeName).length, 1);
      assert.equal(await name.isDisabled(), true);
      await app.signIn(context);
      const recovering = mutation("POST", runtimeCreationPath);
      await save.click();
      const recovered = await recovering;
      assert.equal(recovered.status(), 201, await recovered.text());
      assert.deepEqual(recovered.request().postDataJSON(), frozen);
      const { receipt, catalog: recoveredCatalog } = await recovered.json();
      assert.deepEqual(receipt, lostReceipt);
      const matches = recoveredCatalog.runtimes.filter((entry) => entry.name === runtimeName);
      assert.equal(matches.length, 1);
      const [saved] = matches;
      const row = dialog.locator(`[data-runtime-id="${saved.id}"]`);
      await row.click();
      await name.fill(runtimeName + " updated");
      const path = `/api/harness-runtimes/${saved.id}`;
      const editing = mutation("PATCH", path);
      await save.click();
      const updated = await editing;
      assert.equal(updated.status(), 200, await updated.text());
      assert.equal(updated.request().postDataJSON().revision, saved.revision);
      await row.filter({ hasText: runtimeName + " updated" }).waitFor();
      const toggle = dialog.locator(`[data-harness-toggle="${saved.id}"]`);
      const pingControl = dialog.locator(`[data-harness-ping="${saved.id}"]`);
      const disabling = mutation("PATCH", path + "/enabled");
      await dialog.locator(`[data-harness-more="${saved.id}"]`).click();
      await toggle.click();
      assert.equal((await disabling).status(), 200);
      await pingControl.waitFor();
      assert.equal(await pingControl.isDisabled(), true);
      const enabling = mutation("PATCH", path + "/enabled");
      await dialog.locator(`[data-harness-more="${saved.id}"]`).click();
      await toggle.click();
      assert.equal((await enabling).status(), 200);
      await page.waitForFunction((id) => !document.querySelector(`[data-harness-ping="${id}"]`)?.disabled, saved.id);
      await dialog.locator(`[data-harness-more="${saved.id}"]`).click();
      await dialog.locator(`[data-harness-delete="${saved.id}"]`).click();
      const removing = mutation("DELETE", path);
      await confirmation.locator("button.danger").click();
      const removed = await removing;
      assert.equal(removed.status(), 200, await removed.text());
      await row.waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      console.log(
        `${engine.name()} ${width}: settings aliases, navigation, focus, catalog retry, diagnostic recovery, cancellation, lost creation receipt, account fencing and live fixture mutations verified`,
      );
    } finally {
      releaseFirst();
      releaseSecond();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
