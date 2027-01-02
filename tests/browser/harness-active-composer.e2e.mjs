import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const output = process.env.PANDA_FORCE_HARNESS_COMPOSER_PROOF || ".artifacts/harness-active-composer";
const acpFixture = new URL("../support/antigravity-acp-fixture.mjs", import.meta.url).pathname;
await mkdir(output, { recursive: true });

for (const [engine, width, locale, hint] of [
  [chromium, 1440, "en", "Send after this reply"],
  [webkit, 390, "zh-CN", "等本轮回复结束后发送"],
  [webkit, 390, "zh-HK", "等這輪回覆結束後再傳送"],
  [webkit, 390, "zh-TW", "等這一輪回覆結束後再傳送"],
]) {
  const app = await createAppFixture({
    startupTimeoutMs: 60000,
    async prepareState({ dir }) {
      const home = join(dir, "antigravity-account");
      await mkdir(home);
      await writeFile(join(home, "signed-in"), "");
      for (const name of ["antigravity-live-account", "claude-account"]) {
        const account = join(dir, name);
        await mkdir(account, { mode: 0o700 });
        await writeFile(join(account, "signed-in"), "");
        await writeFile(join(account, "enable-steering"), "");
      }
      await writeFile(join(dir, "zcode-provider.json"), JSON.stringify({ steering: true }));
      const grok = join(dir, "grok-account");
      await mkdir(grok);
      await writeFile(join(grok, "auth.json"), JSON.stringify({ fixture: { liveInput: true } }));
    },
    extraEnvironment: ({ dir }) => ({
      PANDA_FORCE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "grok-live",
          name: "Grok Build",
          accountHome: join(dir, "grok-account"),
          command: new URL("../support/grok-acp-fixture.mjs", import.meta.url).pathname,
        },
      ]),
      PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES: JSON.stringify([
        {
          id: "antigravity",
          name: "Antigravity CLI",
          accountHome: join(dir, "antigravity-account"),
          command: acpFixture,
        },
        {
          id: "antigravity-live",
          name: "Antigravity CLI Active",
          accountHome: join(dir, "antigravity-live-account"),
          command: acpFixture,
        },
      ]),
      PANDA_FORCE_ZCODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "zcode-live",
          name: "ZCode",
          command: new URL("../support/zcode-stdio-fixture.mjs", import.meta.url).pathname,
          builtinConfig: join(dir, "zcode-provider.json"),
          providerConfig: join(dir, "zcode-provider.json"),
          providerId: "fixture",
          model: "fixture",
        },
      ]),
      PANDA_FORCE_CLAUDE_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "claude-code",
          name: "Claude Code",
          accountHome: join(dir, "claude-account"),
          command: acpFixture,
          claudeCommand: acpFixture,
        },
      ]),
    }),
  });
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      isMobile: width < 768,
      hasTouch: width < 768,
    });
    await app.signIn(context);
    await context.addInitScript((language) => {
      if (window === window.top) localStorage.setItem("panda-force-locale", language);
    }, locale);
    const conversations = app.base + "/api/personal/harness/conversations";
    const created = await context.request.post(conversations, {
      headers: { Origin: app.base },
      data: { runtimeId: "antigravity" },
    });
    assert.equal(created.status(), 201);
    const id = (await created.json()).conversation.id;
    const page = await context.newPage();
    const actions = [];
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      if (request.url() === `${conversations}/${id}/runs`) actions.push("send");
      if (request.url() === `${conversations}/${id}/cancel`) actions.push("stop");
    });
    const delayed = Promise.withResolvers();
    const requested = page.waitForRequest(conversations + "/" + id);
    await page.route(
      conversations + "/" + id,
      async (route) => {
        await delayed.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto(app.base + "/task/" + encodeURIComponent("harness:" + id));
    await requested;
    try {
      await page.locator("#harnessButton:visible").waitFor({ timeout: 5000 });
      assert.doesNotMatch(await page.locator("#harnessButton").innerText(), /Codex/i);
      if (await page.locator("#modelButton").isVisible())
        assert.doesNotMatch(await page.locator("#modelLabel").innerText(), /GPT|Codex|Astra/i);
    } finally {
      delayed.resolve();
    }
    await page.locator("#harnessButton:visible").filter({ hasText: "Antigravity" }).waitFor();
    await page.locator("#modelButton:not([hidden])").waitFor({ state: "attached", timeout: 5000 });
    const prompt = page.locator("#prompt");
    const button = page.locator("#sendButton");
    const waiting = page.locator("#composerTurnWait");
    const mode = (value) => page.locator(`#sendButton[data-submit-mode="${value}"]:enabled`).waitFor();
    const serverStatus = (status) =>
      waitFor(async () => {
        const snapshot = await (await context.request.get(`${conversations}/${id}`)).json();
        return snapshot.run?.status === status;
      });

    await page
      .locator("#modelLabel")
      .filter({ hasText: /gemini/i })
      .waitFor({ state: "attached" });
    await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
    await prompt.fill("antigravity.approval");
    await mode("send");
    await button.click();
    const approve = page.locator('[data-harness-permission][data-harness-option="yes"]');
    await approve.waitFor({ timeout: 15000 });
    await mode("stop");
    const listed = async () =>
      (await (await context.request.get(conversations)).json()).conversations.find((row) => row.id === id);
    assert.equal((await listed()).selection.model, "gemini-fixture");
    await prompt.fill("Follow up once the reply finishes.");
    await waiting.waitFor();
    assert.match(await waiting.textContent(), new RegExp(hint));
    assert.equal(await prompt.getAttribute("aria-describedby"), "composerTurnWait");
    await prompt.press("Enter");
    await prompt.press("Tab");
    assert.equal(await prompt.evaluate((node) => document.activeElement === node), false);
    assert.equal(await prompt.inputValue(), "Follow up once the reply finishes.");
    assert.deepEqual(actions, ["send"]);
    assert.equal(await page.locator('#conversation [data-steer="true"]').count(), 0);
    await page.screenshot({ path: join(output, `${locale}-${width}.png`), scale: "css" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await approve.click();
    await serverStatus("complete");
    assert.equal((await listed()).selection.model, "gemini-fixture");
    await mode("send");
    await waiting.waitFor({ state: "hidden" });
    assert.equal(await prompt.inputValue(), "Follow up once the reply finishes.");
    if (width >= 768) {
      const list = await context.newPage();
      await list.goto(app.base + "/tasks");
      const cell = list.locator(`[data-wb="task"][data-id="harness:${id}"] .wb-task-model`);
      await cell.filter({ hasText: "gemini-fixture" }).waitFor({ timeout: 10000 });
      await list.close();
    }
    await prompt.press("Enter");
    await page.getByText("Antigravity reply (high).", { exact: true }).first().waitFor();
    await mode("send");

    await prompt.fill("antigravity.hold");
    await button.click();
    await serverStatus("running");
    await mode("stop");
    await prompt.fill("Follow up after stopping.");
    await waiting.waitFor();
    await button.click();
    await serverStatus("cancelled");
    await mode("send");
    assert.equal(await prompt.inputValue(), "Follow up after stopping.");
    await button.click();
    await serverStatus("complete");
    assert.deepEqual(actions, ["send", "send", "send", "stop", "send"]);

    await page.goto(app.base + "/new");
    await page.locator("#harnessButton").click();
    await page.locator('[data-harness-select="antigravity"]').click();
    await page.locator("#harnessMenu").waitFor({ state: "hidden" });
    const permission = (value) => page.locator(`input[name="session-permission"][value="${value}"]`);
    const openPermissions = async () => {
      await page.locator("#composerSettingsButton").click();
      await page.locator('[data-composer-setting="permissions"]:enabled').click();
    };
    const savePermission = async (value) => {
      await permission(value).check();
      await page.locator('#sessionSettingsForm button[type="submit"]').click();
      await page.locator("#sessionSettingsDialog").waitFor({ state: "hidden" });
    };
    await openPermissions();
    assert(await permission("ask").isChecked());
    await page.screenshot({ path: join(output, `permissions-${locale}-${width}.png`), scale: "css" });
    await savePermission("full-access");
    await page.locator("#confirmFullAccess").click();
    const sendApproval = async () => {
      await prompt.fill("antigravity.approval");
      await button.click();
    };
    await sendApproval();
    const automatic = page.getByText("Fixture approval received.", { exact: true });
    await automatic.last().waitFor();
    assert.equal(await approve.count(), 0);
    await mode("send");
    await page.reload();
    await openPermissions();
    assert(await permission("full-access").isChecked());
    await page.locator("#sessionSettingsDialog [data-settings-dismiss]").first().click();
    await sendApproval();
    await waitFor(async () => (await automatic.count()) === 2);
    await mode("send");
    await openPermissions();
    await savePermission("ask");
    const selectedId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)).replace(/^harness:/, "");
    await waitFor(async () => {
      const response = await context.request.get(`${conversations}/${selectedId}`);
      return response.ok() && (await response.json()).conversation.permissionMode === "ask";
    });
    await sendApproval();
    await approve.waitFor();
    await approve.click();
    await waitFor(async () => (await automatic.count()) === 3);

    const grok = await context.request.post(conversations, {
      headers: { Origin: app.base },
      data: { runtimeId: "grok-live" },
    });
    assert.equal(grok.status(), 201);
    const grokId = (await grok.json()).conversation.id;
    const grokPath = `${conversations}/${grokId}`;
    await page.goto(app.base + "/task/" + encodeURIComponent("harness:" + grokId));
    await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
    await prompt.fill("harness.hold");
    await button.click();
    await page.getByText("Grok fixture reply", { exact: true }).first().waitFor();
    await prompt.fill("Finish as revised.");
    await mode("steer");
    await waiting.waitFor({ state: "hidden" });
    await page.screenshot({ path: join(output, `grok-live-${locale}-${width}.png`), scale: "css" });
    const received = page.waitForResponse((response) => response.url() === grokPath + "/steer");
    if (width === 1440) await prompt.press("Enter");
    else await button.tap();
    const acknowledgement = await received;
    assert.equal(acknowledgement.status(), 201, await acknowledgement.text());
    const { runId } = await acknowledgement.json();
    const input = acknowledgement.request().postDataJSON();
    await page.getByText("Grok fixture reply Revised in the same turn.", { exact: true }).first().waitFor();
    await mode("send");
    const snapshot = await (await context.request.get(grokPath)).json();
    assert.equal(snapshot.run.id, runId);
    assert.equal(snapshot.run.status, "complete");
    const supplements = snapshot.messages.filter((message) => message.steered);
    assert.deepEqual(
      supplements.map((message) => [message.runId, message.text]),
      [[runId, input.text]],
    );
    const replay = await context.request.post(grokPath + "/steer", {
      headers: { Origin: app.base },
      data: input,
    });
    assert.deepEqual(await replay.json(), { runId, replay: true });
    await page.reload();
    await page.getByText("Finish as revised.", { exact: true }).first().waitFor();
    assert.equal(await page.locator("#conversation").getByText("Finish as revised.", { exact: true }).count(), 1);
    if (locale === "en") {
      await prompt.fill("harness.hold");
      await button.click();
      await prompt.fill("Finish too late.");
      await mode("steer");
      const second = page.waitForResponse((response) => response.url() === grokPath + "/steer");
      await prompt.press("Enter");
      const late = await second;
      assert.equal(late.status(), 409);
      assert.equal((await late.json()).code, "deliveryUncertain");
      const updated = await (await context.request.get(grokPath)).json();
      assert.equal(updated.messages.filter((message) => message.steered).length, 1);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    for (const [runtimeId, initial] of [
      ["antigravity-live", "antigravity.hold"],
      ["claude-code", "claude.hold"],
      ["zcode-live", "zcode.hold"],
    ]) {
      const start = await context.request.post(conversations, {
        headers: { Origin: app.base },
        data: { runtimeId },
      });
      assert.equal(start.status(), 201, await start.text());
      const { conversation } = await start.json();
      const path = `${conversations}/${conversation.id}`;
      await page.waitForLoadState("networkidle");
      await page.goto(app.base + "/task/" + encodeURIComponent("harness:" + conversation.id));
      await prompt.fill(initial);
      await button.click();
      const active = await waitFor(async () => {
        const current = await (await context.request.get(path)).json();
        return current.run?.status === "running" && current.canSteer && current.run;
      });
      const zcode = runtimeId === "zcode-live";
      const followup =
        zcode && width === 1440 ? "After the boundary, finish with this detail." : "Supplement: use the second detail.";
      await prompt.fill(followup);
      await mode("steer");
      await page.screenshot({ path: join(output, `${runtimeId}-${locale}-${width}.png`), scale: "css" });
      const response = page.waitForResponse((value) => value.url() === path + "/steer");
      if (width === 1440) await prompt.press("Enter");
      else await button.tap();
      const receipt = await response;
      assert.equal(receipt.status(), 201, await receipt.text());
      assert.equal((await receipt.json()).runId, active.id);
      const input = receipt.request().postDataJSON();
      await mode("send");
      const snapshot = await waitFor(async () => {
        const current = await (await context.request.get(path)).json();
        return current.run?.status === "complete" && current;
      });
      assert.equal(snapshot.run.id, active.id);
      assert.deepEqual(
        snapshot.messages.filter((message) => message.steered).map(({ runId, text }) => [runId, text]),
        [[active.id, input.text]],
      );
      assert(
        snapshot.messages.some(({ text }) =>
          text.includes((zcode ? "ZCode applied: " : "Fixture applied: ") + followup),
        ),
      );
      if (zcode && width === 1440) assert(snapshot.messages.some(({ text }) => text.includes("Primary response.")));
      assert.deepEqual(
        await (
          await context.request.post(path + "/steer", {
            headers: { Origin: app.base },
            data: input,
          })
        ).json(),
        { runId: active.id, replay: true },
      );
      await page.waitForLoadState("networkidle");
      await page.reload();
      const saved = page.locator("#conversation").getByText(followup, { exact: true });
      await saved.waitFor();
      assert.equal(await saved.count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    }
    assert.deepEqual(errors, []);
    console.log(`Grok Build, Antigravity CLI, Claude Code and ZCode active input passed for ${locale} at ${width}px.`);
  } finally {
    await browser.close();
    await app.dispose();
  }
}
