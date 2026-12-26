import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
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

      const routes = [
        ["workspace", "/workspace", '[data-gadget-type-id="system.projects"] .gadget-row', 12],
        ["projects", "/projects", ".wb-project-main", 5],
        ["bots", "/bots", ".bot-home", 5],
        ["tasks", "/tasks", "#wbTaskResults .wb-task-list", 13],
        ["memory", "/project?id=" + project.id + "&tab=memory", ".memory-topic-trail", 5],
        ["create", "/create", ".creation-discovery-card", 10],
      ];
      try {
        for (const [name, path, selector, budget] of routes) {
          const calls = [];
          const observe = (request) => {
            const url = new URL(request.url());
            if (!url.pathname.startsWith("/api/")) return;
            const key =
              url.pathname === "/api/rpc" ? "rpc:" + request.postDataJSON().method : url.pathname + url.search;
            calls.push(key);
          };
          const observeSocket = (socket) =>
            socket.on("framesent", ({ payload }) => {
              if (typeof payload !== "string" || !payload.startsWith("{")) return;
              const frame = JSON.parse(payload);
              if (frame.type === "rpc") calls.push("rpc:" + frame.method);
            });
          page.on("websocket", observeSocket);
          page.on("request", observe);
          const start = Date.now();
          await page.goto(app.base + path, { waitUntil: "domcontentloaded" });
          await page.locator(selector).first().waitFor({ state: "visible" });
          const ready = Date.now() - start;
          // Include one short polling interval after the first usable content.
          await page.waitForTimeout(2100);
          page.off("request", observe);
          page.off("websocket", observeSocket);
          console.log(JSON.stringify({ name, width, ready, requests: calls.length, budget }));
          const context = JSON.stringify({ name, width, calls });
          assert(ready < 5000, context);
          assert(calls.length <= budget, context);
          assert.equal(new Set(calls).size, calls.length, context);
          if (name !== "tasks" && name !== "workspace")
            assert(
              !calls.some((key) =>
                /^(rpc:|\/api\/(approvals|workspace\/context|harness-runtimes|projects\/visibility)\b)/.test(key),
              ),
              context,
            );
          if (name === "create") assert(calls.includes("/api/model-catalog?scope=creation"), context);
        }
        // Switching tabs after lazy startup must still activate the ordinary session transport.
        if (width >= 768) {
          await page.locator('button[data-sidebar-tab="sessions"]').click();

          await page.locator("#threadList .thread-item").first().waitFor();
        }
        assert.deepEqual(errors, []);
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
