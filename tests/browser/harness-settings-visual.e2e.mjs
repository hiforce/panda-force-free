import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const output = process.env.PANDA_FORCE_HARNESS_SETTINGS_PROOF || ".artifacts/harness-settings-visual";
await mkdir(output, { recursive: true });
const kinds = [
  ["minimax-code", "MiniMax Code", "host", "unknown", "MiniMax M4"],
  ["claude-code", "Claude Code", "host", "authentication", "Sonnet"],
  ["antigravity", "Antigravity CLI", "process", "unknown", null],
  ["zcode", "ZCode · GLM-5.3-Flash", "process", "unknown", "GLM-5.3-Flash"],
  ["grok-build", "Grok Build", "process", "unavailable", null],
  ["codex", "Codex", "host", "ready", "GPT-6.2 Sol"],
  ["qwen-code", "Qwen Code · Local A800", "process", "ready", "Qwen4-35B-A3B Q6"],
];
const catalog = {
  revision: 1,
  defaultRuntimeId: "codex",
  canManage: true,
  profiles: [
    ...kinds.map(([id, name, source]) => ({
      id,
      name,
      kind: id,
      deployment: "local",
      connectionSource: source,
      creationSupported: id !== "minimax-code",
      creationDefaultEnabled: id !== "qwen-code" && id !== "minimax-code",
    })),
    {
      id: "codex-api",
      name: "Codex",
      kind: "codex",
      deployment: "local",
      connectionSource: "process",
      modelConnectorProtocol: "responses",
      creationSupported: true,
      creationDefaultEnabled: true,
    },
  ],
  modelConnections: [{ id: "fixture-model", name: "OpenAI compatible", model: "Fixture model", protocol: "responses" }],
  runtimes: kinds.map(([id, name, source, status, model]) => ({
    id,
    name,
    profileId: id,
    kind: id,
    deployment: "local",
    connectionSource: source,
    status,
    enabled: id !== "antigravity",
    botEnabled: id !== "qwen-code",
    botSupported: id !== "qwen-code",
    creationSupported: id !== "minimax-code",
    creationEnabled: id !== "qwen-code" && id !== "minimax-code",
    isDefault: id === "codex",
    defaultModel: model,
    defaultEffort: model ? "high" : null,
    revision: 1,
    access: "administrators",
    models: model
      ? [
          {
            id: model,
            name: model,
            efforts: [
              { id: "low", name: "Low" },
              { id: "high", name: "High" },
            ],
          },
        ]
      : [],
    capabilities: null,
    createdAt: 1,
    updatedAt: 1,
  })),
};
const app = await createAppFixture({ startupTimeoutMs: 60000 });
const records = [];
try {
  for (const [engine, width, locale, theme] of [
    [chromium, 1440, "zh-CN", "aurora"],
    [chromium, 1440, "en", "light"],
    [webkit, 390, "zh-CN", "aurora"],
    [webkit, 390, "zh-HK", "light"],
    [webkit, 320, "zh-TW", "aurora"],
  ]) {
    const browser = await engine.launch({ headless: true, ...(engine === chromium ? { args: ["--no-sandbox"] } : {}) });
    try {
      const context = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 940 }, locale });
      await app.signIn(context);
      await context.addInitScript(
        ({ locale, theme }) => {
          if (window === window.top && /^https?:$/.test(location.protocol)) {
            localStorage.setItem("panda-force-locale", locale);
            localStorage.setItem("panda-force-theme", theme);
          }
        },
        { locale, theme },
      );
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(15000);
      await page.route("**/api/harness-runtimes", (route) => route.fulfill({ json: catalog }));
      await page.goto(app.base + "/settings/general-settings");
      const themeControl = page.locator("#themeSelect");
      await page.locator("#settingsDialog").waitFor({ state: "visible" });
      await themeControl.evaluate((select, value) => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }, theme);
      await page.waitForFunction((value) => document.documentElement.dataset.appearance === value, theme);
      await page.evaluate(() => {
        history.pushState({}, "", "/settings/agent");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      const root = page.locator(".harness-settings");
      await root.locator(".harness-runtime-row").first().waitFor();
      await page.locator(".workbench-chrome:visible").first().waitFor();
      const noOverflow = async () => {
        const overflow = await root.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const row = [...node.querySelectorAll(".harness-runtime-row, .harness-form-panel, .harness-section-fields")];
          return (
            document.documentElement.scrollWidth > innerWidth + 1 ||
            node.scrollWidth > node.clientWidth + 1 ||
            row.some((e) => e.getBoundingClientRect().right > bounds.right + 1)
          );
        });
        assert.equal(overflow, false);
      };
      assert.equal(await root.locator(".harness-runtime-row").count(), kinds.length);
      assert.equal(await root.locator(".harness-runtime-status[data-status=ready]").count(), 2);
      assert.equal(await root.locator(".harness-runtime-default").count(), 1);
      assert.equal(await root.locator(".harness-action-menu:visible").count(), 0);
      await noOverflow();
      await page.screenshot({ path: `${output}/list-${locale}-${width}-${theme}.png`, scale: "css" });
      const more = page.locator('[data-harness-more="minimax-code"]');
      await more.click();
      const menu = page.locator('.harness-action-menu[data-harness-menu="minimax-code"]');
      await menu.waitFor({ state: "visible" });
      assert.equal(await more.getAttribute("aria-expanded"), "true");
      const menuBounds = await menu.boundingBox();
      assert(menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= width + 1);
      await page.screenshot({ path: `${output}/menu-${locale}-${width}-${theme}.png`, scale: "css" });
      await page.keyboard.press("Escape");
      assert.equal(await menu.isVisible(), false);
      assert.equal(await more.getAttribute("aria-expanded"), "false");
      await root.locator('[data-runtime-edit="qwen-code"]').click();
      const form = root.locator(".harness-form");
      await form.waitFor();
      assert.equal(await form.locator('[name="runtimeName"]').inputValue(), "Qwen Code · Local A800");
      assert.equal(await form.locator('[name="profileId"]').isDisabled(), true);
      assert.equal(await form.locator('[name="model"]').inputValue(), "Qwen4-35B-A3B Q6");
      assert.equal(await form.locator(".harness-form-section").count(), 4);
      const capability = form.locator('[name="creationEnabled"]');
      assert.equal(await capability.isChecked(), false);
      await capability.check();
      assert.equal(await capability.isChecked(), true);
      if (engine === chromium) {
        await capability.focus();
        await page.keyboard.press("Space");
        assert.equal(await capability.isChecked(), false);
        await page.keyboard.press("Space");
        assert.equal(await capability.isChecked(), true);
      }
      await form.locator('[name="creationImageUnderstanding"]').uncheck();
      await form.locator(".harness-capability-card").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${output}/capabilities-${locale}-${width}-${theme}.png`, scale: "css" });
      await noOverflow();
      await page.screenshot({ path: `${output}/edit-${locale}-${width}-${theme}.png`, scale: "css" });
      await form.locator('[name="runtimeName"]').fill("Qwen draft");
      await root.locator("[data-harness-back]").click();
      await root.locator('[data-runtime-id="qwen-code"]').click();
      assert.equal(await form.locator('[name="runtimeName"]').inputValue(), "Qwen draft");
      assert.equal(await capability.isChecked(), true);
      await root.locator("[data-harness-cancel]").click();
      await root.locator('[data-runtime-id="qwen-code"]').click();
      assert.equal(await form.locator('[name="runtimeName"]').inputValue(), "Qwen Code · Local A800");
      assert.equal(await capability.isChecked(), false);
      await root.locator("[data-harness-back]").click();
      await root.locator("[data-harness-add]").click();
      await page.route("**/api/harness-runtimes/operations/preview", async (route) => {
        const { profileId } = route.request().postDataJSON();
        await route.fulfill({
          json: {
            profileId,
            models: [
              {
                id: "vision",
                name: "Vision",
                imageInput: true,
                efforts: [{ id: "high", name: "High" }],
                defaultEffort: "high",
              },
              { id: "text", name: "Text", imageInput: false, efforts: [] },
            ],
            capabilities: { imageInput: true },
          },
        });
      });
      await form.locator('[name="profileId"]').selectOption("antigravity");
      await form.locator('[name="runtimeName"]').fill("Antigravity");
      await form.locator('[name="model"]').selectOption("vision");
      assert.equal(await form.locator('[name="runtimeName"]').inputValue(), "Antigravity");
      assert.equal(await form.locator('[name="model"]').inputValue(), "vision");
      assert.equal(await form.locator('[name="creationEnabled"]').isChecked(), true);
      const hint = form.locator('.harness-capability-card [role="status"]');
      const visionHint = await hint.textContent();
      await form.locator('[name="model"]').selectOption("text");
      assert.notEqual(await hint.textContent(), visionHint);
      await noOverflow();
      await form.locator('[name="profileId"]').selectOption("codex-api");
      assert.equal(await form.locator('[name="model"]').inputValue(), "");
      const connector = form.locator('[name="modelConnectorId"]');
      await connector.waitFor();
      await connector.selectOption("fixture-model");
      await form.locator('[name="runtimeName"]').fill("New connector runtime");
      await noOverflow();
      await page.screenshot({ path: `${output}/create-${locale}-${width}-${theme}.png`, scale: "css" });
      assert.deepEqual(errors, []);
      records.push({ width, locale, theme, list: true, menu: true, edit: true, connector: true, noOverflow: true });
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
await writeFile(`${output}/result.json`, JSON.stringify({ passed: true, records }, null, 2));
