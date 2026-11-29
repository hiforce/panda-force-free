import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const output = process.env.PANDA_FORCE_CODEX_PARITY_PROOF || ".artifacts/harness-codex-conversation-parity";
await mkdir(output, { recursive: true });
const app = await createAppFixture({ steerableCodex: true, startupTimeoutMs: 60000 });

try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 390, "zh-TW"],
  ]) {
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
      const projectPath = app.base + "/api/projects";
      const catalog = await (await context.request.get(projectPath)).json();
      const code = "comparison-" + locale.toLowerCase();
      const created = await context.request.post(projectPath, {
        headers: { Origin: app.base },
        data: { name: "Comparison " + locale, code, revision: catalog.revision, operationId: crypto.randomUUID() },
      });
      assert(created.ok(), await created.text());
      const project = (await created.json()).projects.find((entry) => entry.code === code);
      assert(project);
      for (const route of ["personal", "project", "memory-project"]) {
        const useProject = route !== "personal";
        const useMemory = route === "memory-project";
        if (useMemory) {
          const endpoint = projectPath + "/" + project.id + "/memory-policy";
          const { revision } = await (await context.request.get(endpoint)).json();
          const enabled = await context.request.patch(endpoint, {
            headers: { Origin: app.base },
            data: { revision, write: false, recall: true },
          });
          assert.equal(enabled.status(), 200, await enabled.text());
        }
        const page = await context.newPage();
        const errors = [];
        const acceptedSteering = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("request", (request) => {
          if (request.method() === "POST" && request.url().endsWith("/steer"))
            acceptedSteering.push(request.postDataJSON());
        });
        if (useProject) {
          await page.goto(app.base + "/project?id=" + project.id + "&tab=sessions");
          await page.locator('[data-wb="project-new"]').first().click();
          await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
          assert.equal(await page.locator("#sessionProjectSelect").inputValue(), project.id);
        } else await page.goto(app.base + "/new");
        const prompt = page.locator("#prompt");
        const button = page.locator("#sendButton");
        const mode = (value) => page.locator(`#sendButton[data-submit-mode="${value}"]:enabled`).waitFor();
        const conversation = page.locator("#conversation");
        await mode("send");
        await prompt.fill("Start the comparison turn.");
        await button.click();
        await mode("stop");
        const turnId = await button.getAttribute("data-turn-id");
        const sessionId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1));
        assert.equal(sessionId.startsWith("harness:"), useMemory);
        await conversation
          .getByText("I am checking the requirements.", { exact: true })
          .first()
          .waitFor({ state: "attached" });
        await conversation.getByText("printf progress-check", { exact: true }).last().waitFor({ state: "attached" });
        await waitFor(async () => /Comparing the supplied details/.test(await conversation.textContent()));
        await prompt.fill("Use the second detail.");
        await mode("steer");
        assert.equal(await page.locator("#composerTurnWait").isVisible(), false);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        await page.screenshot({
          path: join(output, `${locale}-${route}.png`),
          scale: "css",
        });
        if (width > 768) await prompt.press("Enter");
        else await button.click();
        await conversation.getByText("Accepted Use the second detail.", { exact: true }).waitFor();
        await mode("send");
        assert.equal(await prompt.inputValue(), "");
        assert.equal(await conversation.getByText("Use the second detail.", { exact: true }).count(), 1);
        if (useMemory) {
          assert.equal(acceptedSteering.length, 1);
          const request = acceptedSteering[0];
          assert.equal(request.expectedTurnId, turnId);
          const id = sessionId.slice(8);
          const endpoint = app.base + "/api/personal/harness/conversations/" + id;
          const snapshot = await (await context.request.get(endpoint)).json();
          assert.equal(snapshot.run.id, turnId);
          assert.equal(snapshot.run.status, "complete");
          assert.equal(snapshot.messages.filter((item) => item.steered && item.text === request.text).length, 1);
          const replay = await context.request.post(endpoint + "/steer", {
            headers: { Origin: app.base },
            data: request,
          });
          assert.equal(replay.status(), 201, await replay.text());
          assert.equal((await replay.json()).replay, true);
          const late = await context.request.post(endpoint + "/steer", {
            headers: { Origin: app.base },
            data: { ...request, requestId: crypto.randomUUID(), text: "Too late." },
          });
          assert.equal(late.status(), 409, await late.text());
        }
        await page.reload();
        await waitFor(
          async () => (await conversation.getByText("Use the second detail.", { exact: true }).count()) === 1,
        );
        await conversation.getByText("Accepted Use the second detail.", { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        await page.close();
      }
      await context.close();
      console.log(`Codex project and native conversation controls and progress passed for ${locale} at ${width}px.`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
