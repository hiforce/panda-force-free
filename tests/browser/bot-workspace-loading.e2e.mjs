import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture();
const browser = await chromium.launch();
try {
  for (const [width, failures] of [
    [1440, 0],
    [390, 1],
    [1440, 2],
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN" });
    const code = Promise.withResolvers();
    const data = Promise.withResolvers();
    try {
      await app.signIn(context);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const imports = [];
      const unrelated = [];
      page.on("websocket", () => unrelated.push("websocket"));
      let settings = 0,
        reads = 0;
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
          [
            "/api/account",
            "/api/system/database",
            "/api/harness-runtimes",
            "/api/workspace/context",
            "/api/rpc",
          ].includes(path)
        )
          unrelated.push(path);
        if (path === "/settings-pages.bundle.js") settings++;
        if (path === "/api/bots/workspace") reads++;
      });
      const overview = page.waitForRequest("**/api/bots/workspace");
      if (failures < 2)
        await page.route("**/api/bots/workspace", async (route) => {
          await data.promise;
          await route.continue();
        });
      await page.route("**/bots.bundle.js*", async (route) => {
        imports.push(new URL(route.request().url()).search);
        if (imports.length <= failures) return route.abort("failed");
        // The data request must start without waiting for this module.
        await overview;
        if (failures < 2) await code.promise;
        return route.continue();
      });
      await page.goto(app.base + "/bots", { waitUntil: "domcontentloaded" });
      if (failures === 2) {
        await page.getByRole("button", { name: "重试", exact: true }).click();
      } else {
        const rows = page.locator(".bot-placeholders");
        await rows.waitFor();
        await page.locator(".bot-management-tools[inert]").waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const cold = await rows.boundingBox();
        assert.ok(cold && cold.x + cold.width <= width);
        code.resolve();
        await page.locator(".bot-home .bot-placeholders").waitFor();
        assert.deepEqual(await rows.boundingBox(), cold);
        data.resolve();
      }
      await page.locator(".bot-home:not([aria-busy])").waitFor();
      assert.equal(await page.locator(".bot-placeholders, .bot-management-tools[inert]").count(), 0);
      assert.deepEqual(unrelated, []);
      assert.equal(settings, 0);
      assert.equal(reads, failures === 2 ? 2 : 1);
      const version = new URLSearchParams(imports[0]).get("v");
      assert.match(version, /^[a-f0-9]{64}$/);
      assert.deepEqual(
        imports,
        ["", "&retry=1", "&retry=2"].slice(0, failures + 1).map((suffix) => "?v=" + version + suffix),
      );
      console.log({ width, failures, imports, reads, settings });
    } finally {
      code.resolve();
      data.resolve();
      await context.close();
    }
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await app.signIn(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route("**/bots.bundle.js*", async (route) => {
      await gate;
      await route.continue();
    });
    const requested = page.waitForRequest("**/bots.bundle.js*");
    await page.goto(app.base + "/bots", { waitUntil: "domcontentloaded" });
    await requested;
    await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
    await page.locator('.workbench-navigation [data-route="workspace"]').click();
    await page.waitForURL((url) => url.pathname !== "/bots");
    release();
    await page.evaluate(async () => {
      await import("/bots.bundle.js");
    });
    assert.equal(await page.locator(".bot-home").count(), 0);
    console.log("Late module ignored after leaving Bots");
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
  await app.dispose();
}
