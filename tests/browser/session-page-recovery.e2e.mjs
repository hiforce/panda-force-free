import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture({ startupTimeoutMs: 60_000 });
const output = ".artifacts/session-page-recovery";
await mkdir(output, { recursive: true });
function summaries(first, count) {
  return Array.from({ length: count }, (_, index) => {
    const n = first + index;
    return {
      id: "page-fixture-" + n,
      name: "Page fixture " + n,
      cwd: "/tmp",
      status: "idle",
      createdAt: 1_760_000_000 - n,
      updatedAt: 1_760_000_000 - n,
    };
  });
}
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: width < 500 });
      await context.addInitScript((value) => localStorage.setItem("panda-force-locale", value), locale);
      await app.signIn(context);
      const page = await context.newPage();
      const release = Promise.withResolvers();
      let nextReads = 0;
      await page.route(/\/api\/projects\/history(?:\?.*)?$/, async (route) => {
        const next = new URL(route.request().url()).searchParams.get("cursor");
        if (next !== "older") return route.fulfill({ json: { sessions: summaries(0, 31), nextCursor: "older" } });
        nextReads++;
        await release.promise;
        return route.fulfill({ json: { sessions: summaries(31, 31), nextCursor: null } });
      });
      const open = async (path) => {
        await page.evaluate((value) => {
          history.pushState({ pandaForce: true }, "", value);
          dispatchEvent(new PopStateEvent("popstate"));
        }, path);
        await page.waitForURL((url) => url.pathname === path);
      };
      await page.goto(app.base + "/tasks");
      const results = page.locator("#wbTaskResults");
      const initial = results.locator('[data-id="page-fixture-0"]').first();
      await initial.waitFor();
      const next = () => results.locator('[data-session-page="next"]');
      const entered = page.waitForRequest((request) => new URL(request.url()).searchParams.get("cursor") === "older");
      await next().click();
      await entered;
      if (engine === webkit) {
        await page.locator(".wb-session-create").tap();
        await page.waitForURL((url) => url.pathname === "/new");
      } else {
        await open("/projects");
      }
      await results.waitFor({ state: "hidden" });
      await open("/tasks");
      await initial.waitFor();
      const search = page.locator("#wbTaskSearch");
      await search.focus();
      const replied = page.waitForResponse(
        (response) => new URL(response.url()).searchParams.get("cursor") === "older",
      );
      release.resolve();
      const response = await replied;
      await response.finished();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await initial.isVisible(), true, "Returning to the list must preserve its page");
      assert.equal(
        await search.evaluate((node) => document.activeElement === node),
        true,
        "Old requests must not move focus",
      );
      await next().click();
      await results.locator('[data-id="page-fixture-31"]').first().waitFor();
      assert.equal(nextReads, 1, "The approved history response remains reusable");
      await page.screenshot({ path: output + "/page-" + locale + "-" + width + ".png" });
      console.log(locale, width, "late navigation, focus and explicit cached page advance passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
