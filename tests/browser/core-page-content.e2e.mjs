import { fillComposer } from "../support/composer-settings.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  applicationCreation: true,
  models: [
    {
      id: "gpt-fixture",
      model: "gpt-fixture",
      isDefault: true,
      displayName: "Fixture model",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
    },
  ],
  completedTurnNotifications: true,
  applicationMemory: true,
});

try {
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1440]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 768,
        hasTouch: width < 768,
        locale: "en",
      });
      await app.signIn(context);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      const bundles = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.endsWith(".bundle.js")) bundles.push(url.pathname);
      });
      page.on("pageerror", (error) => errors.push(error.message));
      const api = async (path, data, method = data ? "POST" : "GET") => {
        const response = await context.request.fetch(app.base + path, {
          method,
          data,
          headers: { Origin: app.base },
        });
        assert(response.ok(), path + " " + response.status());
        return response.json();
      };
      const catalog = await api("/api/projects");
      const code = "reg-" + width;
      const project = (
        await api("/api/projects", {
          name: "Project " + width,
          code,
          revision: catalog.revision,
          operationId: crypto.randomUUID(),
        })
      ).projects.find((x) => x.code === code);
      assert(project);
      const bot = (
        await api("/api/bots", {
          name: "Reviewer " + width,
          code: "workspace-" + width,
          instructions: "Check product facts carefully.",
          callbackHosts: ["api.example.com"],
          avatar: { type: "icon", icon: "compass", tone: "warning" },
        })
      ).bot;
      const visible = (selector, hasText) => page.locator(selector).filter({ hasText }).first().waitFor();
      try {
        if (width < 768)
          await page.route(
            "**/api/gadgets/layout",
            (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }),
            { times: 1 },
          );
        await page.goto(app.base + "/workspace");
        if (width < 768) await page.locator("[data-gw=retry-load]").click();
        await visible('[data-gadget-type-id="system.recent"] .gadget-row', /alpha session|Task without a project/i);
        await visible('[data-gadget-type-id="system.projects"] .gadget-row', project.name);
        assert(!bundles.includes("/workbench-documents.bundle.js"));
        assert(!bundles.includes("/conversation-math.bundle.js"));
        assert(!bundles.includes("/content-workspace.bundle.js"));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goto(app.base + "/bots");
        await visible(".bot-home", bot.name);
        if (width < 768)
          await page.route(
            "**/api/projects",
            (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }),
            {
              times: 1,
            },
          );
        await page.goto(app.base + "/projects");
        if (width < 768) await page.locator("[data-project-action=retry]").click();
        await visible(".wb-project-main", project.name);
        await page.goto(app.base + "/tasks");
        await visible("#wbTaskResults .wb-task-list", /alpha session|Task without a project/i);

        const route = "/project?id=" + project.id + "&tab=memory";
        await page.goto(app.base + route);
        const panel = page.locator(".project-memory-view");
        await panel.locator(".memory-topic-trail").first().waitFor();
        const path = "/api/projects/" + project.id + "/memory";
        await api(
          path + "-policy",
          {
            revision: 0,
            write: true,
            recall: true,
            model: { enabled: true, selection: { runtimeId: "codex", model: "gpt-fixture", effort: "medium" } },
          },
          "PATCH",
        );
        const sessions = "/api/personal/harness/conversations";
        const opened = await api(sessions, { runtimeId: "codex", projectId: project.id });
        await api(sessions + "/" + opened.conversation.id + "/runs", {
          requestId: crypto.randomUUID(),
          text: "As a Taipei-based architecture consultant, dumplings and noodles are my favorites.",
        });
        await waitFor(async () => (await api(path)).entries.length === 3);
        await page.reload();
        await panel.locator('[data-memory-mode="records"]').click();
        await visible("[data-memory-entries]", "Likes dumplings and noodles");

        await page.goto(app.base + "/create");
        const prompt = "Write the requirements document. " + width;
        await fillComposer(page, prompt);
        const submitted = page.waitForResponse(
          (r) => r.url().endsWith("/api/personal/document-creations") && r.request().method() === "POST",
        );
        await page.locator("#sendButton").click();
        const { task } = await (await submitted).json();
        await page.locator(".creation-session-status .user-input-card").waitFor();
        await page.goto(app.base + "/create");
        await page.locator("[data-creation-history]").click();
        await visible('[data-activity-task="' + task.id + '"]', prompt);
        assert(!bundles.includes("/workbench-documents.bundle.js"));
        assert(!bundles.includes("/conversation-math.bundle.js"));
        const record = page.locator('[data-activity-task="' + task.id + '"]').first();
        assert(await record.evaluate((node) => node.getBoundingClientRect().right <= innerWidth));
        await page.evaluate(() => {
          const out = document.createElement("section");
          out.id = "math-check";
          out.innerHTML = globalThis.__renderAssistantMarkdown("Inline $E=mc^2$ then $$x^2$$");
          document.body.append(out);
        });
        await page.locator("#math-check .katex-display .katex").waitFor({ state: "attached" });
        assert.equal(await page.locator("#math-check .katex").count(), 2);
        assert.equal(bundles.filter((name) => name === "/conversation-math.bundle.js").length, 1);
        if (width < 768) await page.route("**/workbench-documents.bundle.js*", (route) => route.abort(), { times: 1 });
        await page.goto(app.base + "/documents?project=" + project.id);
        if (width < 768) {
          const retry = page.locator("[data-surface-retry]");
          await retry.or(page.locator(".project-document-authoring")).first().waitFor();
          if (await retry.isVisible()) await retry.click();
        }
        await page.locator(".project-document-authoring").waitFor();
        assert.equal(bundles.filter((name) => name === "/workbench-documents.bundle.js").length, width < 768 ? 2 : 1);
        assert.deepEqual(errors, []);
        console.log("Core content passed", width);
      } catch (error) {
        console.error(page.url(), errors, bundles, (await page.locator("body").innerText()).slice(-900));
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.dispose();
}
