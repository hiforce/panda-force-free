import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const proof = process.env.PANDA_MODAL_DIALOG_PROOF || ".artifacts/shared-modal-dialog";
await mkdir(proof, { recursive: true });
const app = await createAppFixture({ startupTimeoutMs: 60000 });
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [chromium, 1440, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 700,
        hasTouch: width < 700,
        locale,
      });
      await app.signIn(context);
      await context.addInitScript((value) => {
        if (window === window.top) {
          localStorage.setItem("panda-force-locale", value);
          localStorage.setItem("panda-force-theme", value === "en" ? "light" : "aurora");
        }
      }, locale);
      const page = await context.newPage();
      const api = async (path, body) => {
        const response = await context.request.fetch(app.base + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { Origin: app.base },
          ...(body === undefined ? {} : { data: body }),
        });
        assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
        return response.json();
      };
      const show = async (path) => {
        await page.goto(app.base + path);
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
      };
      const inspect = async (dialog, name) => {
        await dialog.waitFor();
        assert.equal(await dialog.evaluate((node) => node.matches(":modal")), true);
        const box = await dialog.boundingBox();
        assert(box && box.x >= -1 && box.x + box.width <= width + 1);
        await page.screenshot({ path: join(proof, name + "-" + locale + ".png") });
      };
      const escape = async (dialog) => {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      };

      await show("/projects");
      const projectStart = page.locator(".project-directory-create");
      await projectStart.focus();
      await projectStart.click();
      const projectDialog = page.locator("#projectDialog");
      await inspect(projectDialog, "project");
      await escape(projectDialog);
      await page.waitForFunction(() => document.activeElement?.classList.contains("project-directory-create"));

      const catalog = await api("/api/projects");
      const code = "modal-" + locale.toLowerCase();
      const created = await api("/api/projects", {
        name: "Modal workspace " + locale,
        code,
        revision: catalog.revision,
      });
      const project = created.projects.find((item) => item.code === code);
      assert(project);
      const scope = "/api/project-document-tree?project=" + project.id;
      const seeded = await api("/api/project-document-tree/documents", {
        id: crypto.randomUUID(),
        projectId: project.id,
        treeVersion: (await api(scope)).version,
        title: "Original document",
      });
      const documentId = seeded.operation.documentId;
      await show("/documents?project=" + project.id + "&document=" + documentId);
      await page.locator(".document-rich-content").waitFor();
      if (!(await page.locator("#authoringDirectory").isVisible()))
        await page
          .locator('[data-authoring-action="reader-directory"]:visible,[data-authoring-action="directory"]:visible')
          .click();
      const menu = page.locator('[data-tree-id="' + documentId + '"] .document-tree-more');
      await menu.click();
      await page.locator('[data-node-command="rename"]').click();
      const documentDialog = page.locator("#authoringDocumentDialog");
      await inspect(documentDialog, "document");
      await documentDialog.locator("#doc-title").fill("Unsaved title");
      await escape(documentDialog);
      assert.equal(
        (await api(scope)).nodes.find((item) => item.documentId === documentId).document.title,
        "Original document",
      );

      await show("/settings/bots");
      const botStart = page.locator("[data-new-bot]");
      await botStart.focus();
      await botStart.click();
      const botDialog = page.locator("dialog.bot-dialog");
      await inspect(botDialog, "bot");
      await botDialog.locator('[name="pf-bot-name"]').fill("Unsaved bot");
      await escape(botDialog);
      await botDialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-new-bot"));
      console.log(
        JSON.stringify({
          width,
          locale,
          projectFocusRestored: true,
          documentCancelPreservedSource: true,
          botDraftRemoved: true,
        }),
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
