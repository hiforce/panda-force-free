import { openComposerSettings } from "../support/composer-settings.mjs";
import assert from "node:assert/strict";
import { chooseReasoning } from "../support/reasoning-slider.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const out = process.env.PANDA_CREATION_ACTIVITY_PROOF || ".artifacts/creation-activity";
await mkdir(out, { recursive: true });
const app = await createAppFixture({
  applicationCreation: true,
  models: [
    {
      id: "gpt-fixture",
      model: "gpt-fixture",
      isDefault: true,
      displayName: "Fixture model",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
    },
  ],
});
const records = [];
try {
  for (const [engine, width, locale] of [
    [chromium, 1600, "en"],
    [chromium, 1600, "zh-CN"],
    [webkit, 430, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
        locale,
        isMobile: width < 768,
        hasTouch: width < 768,
      });
      await context.addInitScript(
        (theme) => {
          if (window === top && /^https?:$/.test(location.protocol)) localStorage.setItem("panda-force-theme", theme);
        },
        locale === "en" ? "light" : "dark",
      );
      await app.signIn(context);
      const page = await context.newPage(),
        errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(20000);
      await page.goto(app.base + "/create");
      const gallery = page.locator(".creation-skill-discovery");
      await gallery.locator('.creation-discovery-card [data-skill-id="software-prd"]:enabled').waitFor();
      assert(!(await page.locator("#sessionInfoButton").isVisible()));
      assert(!(await page.locator("#sessionInspector").isVisible()));
      assert.equal(await page.locator("#composer").count(), 1);
      assert(await page.locator(".creation-entry-composer #composer").isVisible());
      await page.waitForTimeout(400);
      assert(
        await page.locator("#conversation").evaluate((node) => node.scrollTop < 2),
        "Discovery entry must stay at the top",
      );
      await page.screenshot({ path: `${out}/entry-${locale}-${width}.png` });
      await gallery.locator(".creation-discovery-cover img").first().scrollIntoViewIfNeeded();
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".creation-discovery-cover img")].some(
          (img) => img.complete && img.naturalWidth > 0,
        ),
      );
      await gallery
        .locator(".creation-discovery-cover img")
        .first()
        .evaluate((img) => img.decode());
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/gallery-${locale}-${width}.png` });
      const addSkill = gallery.locator('[data-skill-id="software-prd"]');
      if (width < 768) await addSkill.tap();
      else await addSkill.click();
      assert.equal(await addSkill.getAttribute("aria-pressed"), "true");
      assert(await addSkill.evaluate((button) => button === document.activeElement));
      const skill = page.locator('#composerSkills [data-selected-skill="software-prd"]');
      assert(await skill.isVisible());
      await openComposerSettings(page, "model");
      const modelDialog = page.locator("#sessionSettingsDialog[open]");
      await modelDialog.locator('[name="session-runtime-model"]').selectOption("gpt-fixture");
      await chooseReasoning(modelDialog.locator('[name="session-runtime-effort"]'), "high");
      await modelDialog.locator('button[type="submit"]').click();
      await modelDialog.waitFor({ state: "hidden" });
      const prompt = "Write a requirements document for a multi-channel product platform. " + locale;
      await page.locator("#prompt").fill(prompt);
      const submitted = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/personal/document-creations") && response.request().method() === "POST",
      );
      await page.locator("#sendButton").click();
      const firstResponse = await submitted;
      assert.equal(firstResponse.status(), 202, await firstResponse.text());
      const task = (await firstResponse.json()).task;
      assert.equal(firstResponse.request().postDataJSON().effort, "high");
      await page.waitForURL("**/creation/" + task.id + "?creationScope=personal");
      const question = page.locator(".creation-session-status .user-input-card");
      await question.waitFor();
      assert.equal(await page.locator(".creation-skill-discovery").count(), 0);
      assert.equal(await page.locator("#prompt").inputValue(), "");
      await page
        .locator("#conversation .message-text")
        .filter({ hasText: "reviewing the requirements" })
        .first()
        .waitFor();
      if (!(await page.locator("#sessionInspector").isVisible())) await page.locator("#sessionInfoButton").click();
      await page.locator("#sessionInspector").waitFor({ state: "visible" });
      const inspectorWidth = await page
        .locator("#sessionInspector")
        .evaluate((node) => node.getBoundingClientRect().width);
      assert(width < 1081 ? inspectorWidth <= width : inspectorWidth >= 280 && inspectorWidth <= 330);
      assert(await page.locator("#sessionDomainSections .creation-session-records").isVisible());
      assert(
        await page
          .locator("#sessionUsageSection")
          .evaluate((node) => node.nextElementSibling.id === "sessionDomainSections"),
      );
      await page.screenshot({ path: `${out}/inspector-${locale}-${width}.png` });
      if (width < 1081) await page.locator('#sessionInspector [data-session-action="close"]').click();
      if (locale === "en") {
        await page.locator('[data-composer-control="add"]').click();
        await page.locator(".composer-add-menu[open] [data-session-skills]").click();
        const picker = page.locator(".creation-skill-browser[open]");
        await picker.locator('[data-skill-category="research"]').click();
        await picker.locator('[data-skill-id="research-digest"]').click();
        await picker.locator("footer [data-skill-browser-close]").click();
        const uploaded = page.waitForResponse(
          (response) =>
            response.url().includes("/api/creation-materials?name=") && response.request().method() === "POST",
        );
        await page.locator("#attachmentInput").setInputFiles({
          name: "fields.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("field,required\nsize,true\n"),
        });
        assert.equal((await uploaded).status(), 201);
        await page.locator("#prompt").fill("Also include the supplied field mapping in the requirements.");
        const message = page.waitForResponse(
          (response) =>
            response.url().endsWith("/document-creations/message") && response.request().method() === "POST",
        );
        await page.locator("#sendButton").click();
        const accepted = await message;
        assert.equal(
          accepted.status(),
          202,
          (await accepted.text()) + " " + JSON.stringify(accepted.request().postDataJSON()),
        );
        assert.equal((await accepted.json()).task.id, task.id);
        assert.deepEqual(
          accepted
            .request()
            .postDataJSON()
            .selections.map((selection) => selection.id),
          ["research-digest"],
        );
        await page.locator("#conversation .user-message").filter({ hasText: "supplied field mapping" }).waitFor();
        await waitFor(() =>
          app
            .calls()
            .some(
              (call) =>
                call.method === "turn/steer" &&
                call.params.expectedTurnId &&
                call.params.input[0].text.includes("supplied field mapping"),
            ),
        );
        assert.equal(await page.locator("#composerAttachments .composer-attachment").count(), 0);
      }
      await question.locator(".user-input-option").first().click();
      await page.waitForTimeout(1700);
      assert(await question.locator('input[type="radio"]').first().isChecked());
      if (locale === "en") {
        await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("zh-CN"));
        assert(await question.locator('input[type="radio"]').first().isChecked());
        await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("en"));
      }
      await question.locator(".user-input-submit").click();
      await page.locator("[data-creation-open]:visible").waitFor();
      while (await page.locator('#composerSkills [data-skill-action="remove"]').count())
        await page.locator('#composerSkills [data-skill-action="remove"]').first().click();
      assert.equal(await page.locator("#composerSkills [data-selected-skill]").count(), 0);
      await page.locator("#prompt").fill("Add clear acceptance criteria and access-control requirements.");
      await page.waitForTimeout(1600);
      assert.match(await page.locator("#prompt").inputValue(), /acceptance criteria/);
      if (locale === "en") {
        let dropped = false;
        await page.route("**/api/personal/document-creations/message", async (route) => {
          if (dropped) return route.continue();
          dropped = true;
          const accepted = await route.fetch();
          assert.equal(accepted.status(), 202);
          await route.abort("failed");
        });
        await page.locator("#sendButton").click();
        await page.locator(".creation-session-notice button").waitFor();
        await page.locator("#prompt").fill("Keep this new draft while recovering the previous submission.");
        await page.reload();
        await page.locator(".creation-session-notice button").waitFor();
        assert.match(await page.locator("#prompt").inputValue(), /new draft/);
        await page.locator(".creation-session-notice button").click();
      } else await page.locator("#sendButton").click();
      await page.waitForURL((url) => url.pathname.startsWith("/creation/") && !url.pathname.endsWith(task.id));
      await page.locator(".creation-session-status .user-input-card").waitFor();
      assert.equal(
        await page.locator("#composerSkills [data-selected-skill]").count(),
        0,
        "Removed skills must stay removed",
      );
      if (locale === "en") assert.match(await page.locator("#prompt").inputValue(), /new draft/);
      await page.screenshot({ path: `${out}/conversation-${locale}-${width}.png` });
      await page.locator(".creation-session-actions [data-creation-new]").click();
      await gallery.locator(".creation-discovery-card").first().waitFor();
      assert(!(await page.locator("#sessionInfoButton").isVisible()));
      assert.equal(await page.locator("#conversation [data-activity-list]").count(), 0);
      const firstCard = gallery.locator(".creation-discovery-card").first();
      const geometry = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        const input = document.querySelector("#prompt");
        const card = rect(".creation-discovery-card");
        const cover = rect(".creation-discovery-card .template-cover");
        const caption = rect(".creation-discovery-caption");
        const button = rect(".creation-discovery-add");
        const icon = rect(".creation-discovery-add .icon-slot");
        return {
          inputMinimum: Number.parseFloat(getComputedStyle(input).minHeight),
          emptyInputHeight: input.value ? 0 : input.getBoundingClientRect().height,
          firstCardBottom: card.bottom,
          coverFits:
            Math.abs(cover.left - card.left - 1) < 1 &&
            Math.abs(card.right - cover.right - 1) < 1 &&
            Math.abs(cover.top - card.top - 1) < 1 &&
            Math.abs(cover.height - (cover.width * 9) / 16) < 1,
          addInCaption:
            button.top >= cover.bottom - 1 &&
            button.bottom <= caption.bottom &&
            Math.abs(button.top + button.height / 2 - caption.top - caption.height / 2) < 1 &&
            button.width >= 44 &&
            button.height >= 44 &&
            icon.width <= 28 &&
            icon.height <= 28,
          captionHeight: caption.height,
          captionLimit: (() => {
            const css = (name) => getComputedStyle(document.querySelector(".creation-discovery-" + name));
            const details = css("details");
            return (
              2 * parseFloat(css("title").lineHeight) +
              (document.querySelector(".creation-discovery-delivery")?.getBoundingClientRect().height ?? 0) +
              parseFloat(css("copy").rowGap) +
              parseFloat(details.paddingTop) +
              parseFloat(details.paddingBottom) +
              1
            );
          })(),
          columns: getComputedStyle(document.querySelector(".creation-discovery-grid")).gridTemplateColumns.split(" ")
            .length,
          viewportHeight: innerHeight,
        };
      });
      assert.equal(geometry.inputMinimum, width < 768 ? 96 : 112);
      assert(geometry.emptyInputHeight <= geometry.inputMinimum + 2);
      assert(geometry.coverFits, "Skill covers must fill the card at 16:9");
      assert(geometry.addInCaption, "Add has a full touch target below the cover with a compact icon");
      assert(
        geometry.captionHeight <= Math.max(geometry.captionLimit, 60),
        "Caption fits two title lines and a delivery label",
      );
      if (width <= 430) assert.equal(geometry.columns, 2);
      assert(geometry.firstCardBottom < geometry.viewportHeight, "Skills must be actionable on the first screen");
      await page.screenshot({ path: `${out}/home-${locale}-${width}.png` });
      const cover = await firstCard.locator(".template-cover").boundingBox();
      await page.mouse.click(cover.x + cover.width / 2, cover.y + cover.height / 2);
      const detail = page.locator(".creation-skill-detail[open]");
      await detail.waitFor();
      assert((await detail.locator(".creation-skill-readme").innerText()).trim().length > 0);
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "hidden" });
      assert(
        await firstCard.locator("[data-skill-action=details]").evaluate((node) => document.activeElement === node),
      );
      await page.locator("[data-creation-history]").press("Enter");
      await page.locator(".creation-history-page [data-activity-task]").first().waitFor();
      await page.screenshot({ path: `${out}/history-${locale}-${width}.png` });
      await page.goBack();
      await firstCard.waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.deepEqual(errors, []);
      records.push({ locale, width, inspectorWidth, actualRoute: true, coverFits: true, addInCaption: true, errors });
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
await writeFile(out + "/results.json", JSON.stringify(records, null, 2));
console.log(JSON.stringify(records));
