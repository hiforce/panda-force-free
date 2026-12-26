import assert from "node:assert/strict";
import { createBrowserFixture } from "../support/browser-runtime.mjs";

const runtime = await createBrowserFixture();
const browser = await runtime.launchBrowser();
try {
  for (const width of [320, 390, 430, 1440]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      isMobile: width < 768,
      hasTouch: width < 768,
    });
    await page.goto(runtime.base, { waitUntil: "networkidle" });
    await page.waitForFunction(() => globalThis.__pandaForceDebug);
    await page.evaluate(async () => {
      await globalThis.__pandaForceI18n.setPreference("zh-CN");
      const api = globalThis.__pandaForceDebug;
      api.mutations.set("active", { id: "tools", cwd: api.state.config.defaultCwd, source: "local" });
      api.workbench.threadOpened("tools");
      for (const [id, kind] of [
        ["first", "read"],
        ["second", undefined],
      ]) {
        api.notify("item/started", {
          threadId: "tools",
          turnId: "turn",
          item: { type: "mcpToolCall", id, kind, tool: "docs/" + "long-file-name".repeat(4), status: "inProgress" },
        });
      }
    });
    const button = page.locator(".activity-group:not(.single) .activity-summary").last();
    await button.waitFor({ timeout: 5000 });
    const label = button.locator(".activity-summary-copy");
    assert.equal(await label.textContent(), "正在处理");
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    assert.ok(await label.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
    await button.click();
    const row = page.locator('[data-item-id="first"] .activity-name');
    await row.waitFor({ timeout: 5000 });
    assert.match(await row.textContent(), /^正在读取/);
    assert.ok(
      await row.evaluate(
        (el) => getComputedStyle(el).textOverflow === "ellipsis" && el.getBoundingClientRect().right <= innerWidth + 1,
      ),
    );
    const first = page.locator('[data-item-id="first"]');
    const second = page.locator('[data-item-id="second"]');
    const top = await first.boundingBox();
    assert.ok((await second.boundingBox()).y - top.y >= 40);
    await first.click();
    const output = page.locator('[data-item-id="first"] + .activity-output');
    assert.equal(await output.textContent(), "docs/" + "long-file-name".repeat(4));
    assert.ok(await output.isVisible());
    assert.ok(await output.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await first.press("Enter");
    assert.equal(await output.isVisible(), false);
    await button.click();
    assert.equal(await first.isVisible(), false);
    const singleLine = async (expected) => {
      assert.equal(await label.textContent(), expected);
      assert.ok(
        await label.evaluate(
          (el) =>
            getComputedStyle(el).whiteSpace === "nowrap" &&
            el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.parentElement.getBoundingClientRect().right <= innerWidth + 1,
        ),
        expected,
      );
    };
    await singleLine("正在处理");
    await page.evaluate(() => {
      const api = globalThis.__pandaForceDebug;
      for (const id of ["first", "second"])
        api.notify("item/completed", {
          threadId: "tools",
          turnId: "turn",
          item: { type: "mcpToolCall", id, tool: "tool", status: "completed" },
        });
    });
    await singleLine("处理过程");
    await page.evaluate(() =>
      globalThis.__pandaForceDebug.notify("item/started", {
        threadId: "tools",
        turnId: "turn",
        item: { type: "commandExecution", id: "cmd", command: "bun test", status: "inProgress" },
      }),
    );
    await singleLine("正在运行命令");
    await page.evaluate(() =>
      globalThis.__pandaForceDebug.notify("item/completed", {
        threadId: "tools",
        turnId: "turn",
        item: {
          type: "plan",
          id: "plan-test",
          status: "completed",
          plan: [
            { step: "检查文件", status: "completed" },
            { step: "检查网络", status: "inProgress" },
          ],
        },
      }),
    );
    const plan = page.locator('[data-item-id="plan-test"]');
    assert.match(await plan.textContent(), /1\/2 · 检查网络/);
    await plan.click({ timeout: 3000 });
    assert.equal(
      await page.locator('[data-item-id="plan-test"] + .activity-output').textContent(),
      "✓ 检查文件\n→ 检查网络",
    );
    await page.evaluate(() =>
      globalThis.__pandaForceDebug.notify("item/started", {
        threadId: "tools",
        turnId: "turn",
        item: { type: "commandExecution", id: "single-command", command: "bun test", status: "inProgress" },
      }),
    );
    const command = page.locator('[data-item-id="single-command"] .activity-name');
    assert.equal(await command.textContent(), "正在运行命令");
    assert.ok(
      await command.evaluate(
        (el) =>
          el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1 && el.scrollWidth <= el.clientWidth + 1,
      ),
    );
    console.log(width, "tool summary and expanded activity passed");
    await page.close();
  }
} finally {
  await browser.close();
}
