import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
const app = await createAppFixture(),
  browser = await chromium.launch({ headless: true }),
  context = await browser.newContext({ locale: "zh-CN", colorScheme: "dark", viewport: { width: 1100, height: 500 } });
try {
  await app.signIn(context);
  const api = async (code) => {
    const r = await context.request.post(app.base + "/api/bots", {
      data: {
        code,
        name: code === "first" ? "Rocky" : "Sidebar Panda " + code,
        avatar: { type: "icon", icon: "owl", tone: "accent" },
      },
      headers: { Origin: app.base },
    });
    assert.ok(r.ok());
    return (await r.json()).bot;
  };
  const first = await api("first"),
    page = await context.newPage();
  // Enter directly through a non-assistant route, before the assistant stylesheet is available.
  for (const width of [430, 1100]) {
    const cold = await context.newPage();
    await cold.setViewportSize({ width, height: 800 });
    await cold.goto(app.base + "/create");
    await cold.locator("#workspacePreparation").waitFor({ state: "hidden" });
    if (width < 768) await cold.locator("#workspaceNavigationToggle").click();
    const shortcut = cold.locator(`[data-bot-shortcut="${first.id}"]`);
    await shortcut.waitFor({ timeout: 8000 });
    const style = await shortcut.evaluate((link) => ({
      display: getComputedStyle(link).display,
      decoration: getComputedStyle(link).textDecorationLine,
      height: link.getBoundingClientRect().height,
      offset: link.getBoundingClientRect().left - link.closest(".bot-sidebar-list").getBoundingClientRect().left,
      sheets: [...document.styleSheets].filter((sheet) => sheet.href?.includes("/bots.css")).length,
    }));
    assert.equal(style.display, "flex");
    assert.equal(style.decoration, "none");
    assert.equal(style.sheets, 0);
    assert.ok(style.offset > 0 && style.height >= (width < 768 ? 44 : 36));
    await cold.close();
  }
  let release, entered;
  const waiting = new Promise((resolve) => (release = resolve)),
    started = new Promise((resolve) => (entered = resolve));
  let held = false;
  await page.route("**/api/bots/navigation", async (route) => {
    if (!held) {
      held = true;
      const response = await route.fetch();
      entered();
      await waiting;
      await route.fulfill({ response });
    } else await route.continue();
  });
  await page.goto(app.base + "/bots");
  await started;
  const newBot = await api("created-during-navigation");
  await page.evaluate(() => window.dispatchEvent(new Event("panda-bots-changed")));
  release();
  await page.locator(`[data-bot-shortcut="${newBot.id}"]`).waitFor();
  assert.equal(await page.locator(`[data-bot-shortcut="${first.id}"]`).count(), 1);
  for (let i = 0; i < 14; i++) await api("extra-" + i);
  await page.evaluate(() => window.dispatchEvent(new Event("panda-bots-changed")));
  await page.waitForFunction(() => document.querySelectorAll("[data-bot-shortcut]").length === 16);
  const region = page.locator('.bot-sidebar-list > [role="list"]'),
    bounds = await region.boundingBox();
  assert.ok(bounds.height <= 101);
  const last = page.locator("[data-bot-shortcut]").last();
  await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
  await last.focus();
  await last.scrollIntoViewIfNeeded();
  assert.ok(await region.evaluate((n) => n.scrollTop > 0));
  await page.keyboard.press("Enter");
  await page.locator("[data-clear]:enabled").waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  console.log(
    JSON.stringify({ staleCatalogCannotReplaceCreatedBot: true, shortViewportScroll: true, keyboardDirectChat: true }),
  );
} finally {
  await context.close();
  await browser.close();
  await app.dispose();
}
