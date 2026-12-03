import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

async function verifyCatalogRefresh(page, trigger) {
  const menu = page.locator("#harnessMenu"),
    waiting = menu.locator(".harness-options [role=status]"),
    selections = menu.locator("[data-harness-select]"),
    matches = (url) =>
      url.pathname === "/api/model-catalog" &&
      url.searchParams.get("scope") === "creation" &&
      !url.searchParams.has("runtimeId");
  async function outdatedResponse(oldFirst) {
    const observed = [Promise.withResolvers(), Promise.withResolvers()],
      replies = [Promise.withResolvers(), Promise.withResolvers()];
    let next = 0;
    const intercept = async (route) => {
      const index = next++;
      if (!replies[index]) return route.continue();
      observed[index].resolve(route.request());
      await replies[index].promise;
      if (index !== 0) return route.continue();
      return oldFirst ? route.continue() : route.fulfill({ status: 503, json: { code: "unavailable" } });
    };
    await trigger.click();
    await selections.first().waitFor();
    await page.route(matches, intercept);
    async function refresh() {
      const requested = page.waitForRequest((request) => matches(new URL(request.url())), { timeout: 5000 });
      await page.evaluate(() => window.dispatchEvent(new Event("panda-force:harness-runtimes-updated")));
      await requested;
    }
    async function deliver(index) {
      const request = await observed[index].promise;
      const received = page.waitForResponse((response) => response.request() === request);
      replies[index].resolve();
      await received;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    try {
      await refresh();
      const status = await waiting.textContent();
      await refresh();
      if (oldFirst) {
        await deliver(0);
        assert.equal(await waiting.textContent({ timeout: 1000 }), status);
        await deliver(1);
      } else {
        await deliver(1);
        await selections.first().waitFor();
        await deliver(0);
      }
      assert(await selections.first().isVisible());
      assert.equal(await menu.locator("[data-harness-retry]").count(), 0);
      await page.keyboard.press("Escape");
      assert(await trigger.evaluate((button) => button === document.activeElement));
    } finally {
      replies.forEach(({ resolve }) => resolve());
      await page.unrouteAll({ behavior: "wait" });
    }
  }
  await outdatedResponse(true);
  await outdatedResponse(false);
}

async function verifySelectionAfterReturning(page, app, width, brief) {
  const response = await page.request.get(app.base + "/api/model-catalog?scope=creation");
  assert(response.ok(), await response.text());
  const catalog = await response.json(),
    runtime = { ...catalog.runtimes[0], id: "late-model-fixture", name: "Late discovery fixture" },
    list = (url) =>
      url.pathname === "/api/model-catalog" &&
      url.searchParams.get("scope") === "creation" &&
      !url.searchParams.has("runtimeId"),
    discovers = (url) => url.pathname === "/api/model-catalog" && url.searchParams.get("runtimeId") === runtime.id;
  await page.route(list, (route) => route.fulfill({ json: { ...catalog, runtimes: [...catalog.runtimes, runtime] } }));
  const pending = Promise.withResolvers();
  await page.route(discovers, async (route) => {
    await pending.promise;
    await route.fulfill({ json: { runtime } });
  });
  const trigger = page.locator("#harnessButton"),
    nav = page.locator(width < 768 ? ".workbench-mobile-nav" : "#sidebar");
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("panda-force:harness-runtimes-updated")));
    await trigger.click();
    const request = page.waitForRequest((value) => discovers(new URL(value.url())));
    await page.locator(`[data-harness-select="${runtime.id}"]`).click();
    const selected = await request;
    await page.locator('#harnessButton[aria-busy="true"]').waitFor();
    await nav.locator('[data-route="skills"]').click();
    await page.waitForURL("**/skills");
    await nav.locator('[data-route="create"]').click();
    await page.waitForURL("**/create");
    await page.waitForFunction((text) => document.querySelector("#prompt")?.value === text, brief);
    const received = page.waitForResponse((value) => value.request() === selected);
    pending.resolve();
    await received;
    await page.locator('#harnessButton[aria-busy="false"][aria-label$=" · Codex"]').waitFor();
    assert.equal(await page.locator("#prompt").inputValue(), brief);
  } finally {
    pending.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
}

const app = await createAppFixture({ applicationCreation: true });
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-HK"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale, hasTouch: width < 768 });
      await app.signIn(context);
      const page = await context.newPage(),
        trigger = page.locator('#harnessButton[aria-label$=" · Codex"]'),
        errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(10000);
      await page.goto(app.base + "/create");
      await trigger.waitFor();
      const input = page.locator("#prompt"),
        brief = "Retain this creation brief while the runtime catalog refreshes.";
      await input.fill(brief);
      await verifyCatalogRefresh(page, trigger);
      assert.equal(await input.inputValue(), brief);
      await verifySelectionAfterReturning(page, app, width, brief);
      assert.deepEqual(errors, []);
      console.log(locale + " " + width + ": stale responses preserve the menu, focus, selected runtime and draft");
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
