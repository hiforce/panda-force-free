import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { BROWSER_STEERING_RECEIPT } from "../../src/shared/browser-rpc-compat.js";
import { createAppFixture } from "../support/app-fixture.mjs";
import { fillComposer } from "../support/composer-settings.mjs";

const app = await createAppFixture({ steerableCodex: true, steeringEchoClientId: false, startupTimeoutMs: 60000 });
const output = ".artifacts/native-steering-receipt";
await mkdir(output, { recursive: true });
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 768,
        hasTouch: width < 768,
      });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (window === window.top) localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      let steeringId;
      let lost = 0;
      let lookups = 0;
      let receipt;
      const receivedReceipt = Promise.withResolvers();
      const deliverReceipt = Promise.withResolvers();
      const before = app.calls().filter((call) => call.method === "turn/steer").length;
      await page.routeWebSocket("**/ws", (route) => {
        if (width < 768) {
          route.close();
          return;
        }
        const server = route.connectToServer();
        route.onMessage((message) => {
          const value = JSON.parse(String(message));
          if (value.method === "turn/steer") steeringId = value.id;
          server.send(message);
        });
        server.onMessage((message) => {
          const value = JSON.parse(String(message));
          if (value.type !== "rpc/result" || value.id !== steeringId) {
            route.send(message);
            return;
          }
          lost++;
          route.close({ code: 1011 });
          server.close({ code: 1011 });
        });
      });
      await page.route("**/api/rpc", async (route) => {
        const payload = route.request().postDataJSON();
        if (payload.method === BROWSER_STEERING_RECEIPT) {
          lookups++;
          const response = await route.fetch();
          receipt = await response.json();
          if (width === 1440) {
            receivedReceipt.resolve();
            await deliverReceipt.promise;
          }
          return route.fulfill({ response, json: receipt });
        }
        if (width < 768 && payload.method === "turn/steer") {
          const response = await route.fetch();
          assert.equal((await response.json()).type, "rpc/result");
          lost++;
          return route.abort("connectionreset");
        }
        return route.continue();
      });

      await page.goto(app.base + "/new");
      await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
      await fillComposer(page, "Start the comparison turn.");
      await page.locator("#composer").evaluate((form) => form.requestSubmit());
      await page.locator(".assistant-commentary").getByText("I am checking the requirements.").waitFor();
      const prompt = "Check the recovery path on " + width;
      const followUp = "Keep the new draft when returning";
      const originatingThread = await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id);
      await fillComposer(page, prompt);
      await page.locator("#composer").evaluate((form) => form.requestSubmit());
      if (width === 1440) {
        try {
          await Promise.race([
            receivedReceipt.promise,
            page.waitForTimeout(6000).then(() => assert.fail("The browser did not ask for a steering receipt")),
          ]);
          await fillComposer(page, followUp);
          await page.evaluate(() => globalThis.__pandaForceDebug.startNewTask());
          const response = page.waitForResponse(
            (value) =>
              value.url().endsWith("/api/rpc") && value.request().postDataJSON().method === BROWSER_STEERING_RECEIPT,
          );
          deliverReceipt.resolve();
          await response;
          await page.evaluate(() => new Promise(requestAnimationFrame));
        } finally {
          deliverReceipt.resolve();
        }
        await page.evaluate((id) => globalThis.__pandaForceDebug.openThread(id), originatingThread);
        assert.equal(await page.locator("#prompt").inputValue(), followUp);
      }
      await page.getByText("Accepted " + prompt, { exact: true }).waitFor();
      const message = page.locator(".user-turn").filter({ hasText: prompt });
      const sent = width < 768 ? "已发送" : "Sent";
      await page
        .waitForFunction(
          (text) =>
            [...document.querySelectorAll(".user-turn")].filter(
              (node) => node.querySelector(".user-message")?.textContent === text,
            ).length === 1,
          prompt,
        )
        .catch(async (error) => {
          console.error(await message.evaluateAll((nodes) => nodes.map((node) => ({ ...node.dataset }))));
          throw error;
        });
      await message.locator(".steer-message-status").getByText(sent, { exact: true }).waitFor();
      assert.equal(await message.count(), 1);
      assert.equal(await page.locator(".user-turn[data-delivery=unconfirmed]").count(), 0);
      assert.equal(lost, 1);
      assert.equal(lookups, 1);
      assert.equal(receipt.type, "rpc/result");
      assert.ok(receipt.result.turnId);
      assert.equal(app.calls().filter((call) => call.method === "turn/steer").length, before + 1);
      assert.deepEqual(pageErrors, []);
      await page.screenshot({ path: output + "/" + width + ".png" });
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
