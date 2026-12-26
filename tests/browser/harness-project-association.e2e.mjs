import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";
const out = process.env.PANDA_HARNESS_PROJECT_PROOF || ".artifacts/harness-project-association";
await mkdir(out, { recursive: true });
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  extraEnvironment: ({ dir }) => {
    const account = join(dir, "grok-account");
    mkdirSync(account, { recursive: true });
    writeFileSync(join(account, "auth.json"), JSON.stringify({ fixture: { access_token: "fixture-only" } }));
    return {
      PANDA_FORCE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "grok-local",
          name: "Grok Local",
          command: resolve("tests/support/grok-acp-fixture.mjs"),
          accountHome: account,
        },
      ]),
    };
  },
});
const records = [];
try {
  for (const locale of (process.env.PANDA_HARNESS_PROJECT_LOCALES || "en,zh-CN,zh-HK,zh-TW").split(","))
    for (const [engine, width] of [
      [chromium, 1440],
      [webkit, 390],
    ]) {
      const browser = await engine.launch(),
        context = await browser.newContext({
          viewport: { width, height: 900 },
          isMobile: width < 768,
          hasTouch: width < 768,
          ignoreHTTPSErrors: process.env.PANDA_TEST_HTTPS === "true",
        });
      let page;
      const suffix = locale.toLowerCase() + "-" + width;
      try {
        await context.addInitScript((locale) => {
          if (/^https?:$/.test(location.protocol)) localStorage.setItem("panda-force-locale", locale);
        }, locale);
        await app.signIn(context);
        const api = async (path, body, method = body === undefined ? "GET" : "POST") => {
          const r = await context.request.fetch(app.base + path, {
            method,
            headers: { Origin: app.base },
            ...(body === undefined ? {} : { data: body }),
          });
          assert(r.ok(), path + " " + r.status() + " " + (await r.text()));
          return r.json();
        };
        let cat = await api("/api/projects");
        cat = await api("/api/projects", {
          name: "Project A " + suffix,
          code: "project-a-" + suffix,
          revision: cat.revision,
          operationId: crypto.randomUUID(),
        });
        const a = cat.projects.find((p) => p.code === "project-a-" + suffix);
        cat = await api("/api/projects", {
          name: "Project B " + suffix,
          code: "project-b-" + suffix,
          revision: cat.revision,
          operationId: crypto.randomUUID(),
        });
        const b = cat.projects.find((p) => p.code === "project-b-" + suffix);
        page = await context.newPage();
        page.setDefaultTimeout(25000);
        const projectCatalogPath = (url) => url.pathname === "/api/projects";
        const navigate = async (url) => {
          // Let owned snapshot reads settle before deliberately replacing the fixture document.
          await page.waitForLoadState("networkidle");
          await page.goto(url);
        };
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await navigate(app.base + "/project?id=" + a.id + "&tab=sessions");
        await page.locator('[data-wb="project-new"]').first().click();
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
        assert.equal(await page.locator("#sessionProjectSelect").inputValue(), a.id);
        await page.locator("#harnessButton").click();
        await page.locator('[data-harness-select="grok-local"]').click();
        await page.locator("#harnessMenu").waitFor({ state: "hidden" });
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
        await page.locator("#prompt").fill("A project conversation " + suffix);
        const releaseCatalog = Promise.withResolvers();
        let assignmentWrites = 0;
        let failCatalogRead = locale === "en";
        const holdCatalog = async (route) => {
          if (route.request().method() === "GET") {
            await releaseCatalog.promise;
            if (failCatalogRead) return route.fulfill({ status: 503, json: { error: "Fixture catalog unavailable" } });
          }
          await route.continue();
        };
        const observeAssignment = (route) => {
          assignmentWrites++;
          return route.continue();
        };
        await page.route(projectCatalogPath, holdCatalog);
        await page.route("**/api/projects/assign", observeAssignment);
        const firstRun = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            /\/api\/personal\/harness\/conversations\/[^/]+\/runs$/.test(new URL(r.url()).pathname),
        );
        const created = page.waitForResponse(
          (r) => new URL(r.url()).pathname === "/api/personal/harness/conversations" && r.request().method() === "POST",
        );
        await page.locator("#composer").evaluate((form) => form.requestSubmit());
        const response = await created;
        assert.equal(response.status(), 201, await response.text());
        const managed = await response.json(),
          id = "harness:" + managed.conversation.id;
        assert.equal(managed.conversation.projectId, a.id);
        await waitFor(async () =>
          (await api("/api/projects")).assignments.some((s) => s.id === id && s.projectId === a.id),
        );
        await page.waitForFunction((id) => globalThis.__pandaForceDebug?.state.active?.id === id, id);
        const contextBanner = page.locator("#businessProjectContext");
        try {
          assert.equal((await firstRun).status(), 201);
          await contextBanner.locator('[role="status"]').waitFor({ state: "attached" });
          const heading = page.locator("#sessionHeadingProject");
          assert.equal(await heading.textContent(), await contextBanner.locator('[role="status"]').textContent());
          assert.equal(await contextBanner.locator('[data-wb="session-project"]').count(), 0);
          assert.equal(await heading.isDisabled(), true);
          assert.equal(assignmentWrites, 0, "A committed managed binding must never send a fallback assignment");
          if (locale === "en") await page.screenshot({ path: join(out, "binding-loading-" + suffix + ".png") });
        } finally {
          releaseCatalog.resolve();
        }
        if (failCatalogRead) {
          await page.locator("#sessionInfoButton").click();
          await page.waitForFunction(() => document.querySelector("#sessionAssociateProject")?.title === "Retry");
          assert.equal(await page.locator("#sessionMemoryControl").isHidden(), true);
          await page.screenshot({ path: join(out, "binding-retry-" + suffix + ".png") });
          failCatalogRead = false;
          await page.locator("#sessionAssociateProject").click();
        }
        await page.waitForFunction(
          (name) => document.querySelector("#sessionHeadingProject")?.textContent === name,
          a.name,
        );
        assert.equal(assignmentWrites, 0, "Retrying a catalog check must only read the committed binding");
        await page.unroute(projectCatalogPath, holdCatalog);
        await page.unroute("**/api/projects/assign", observeAssignment);
        await waitFor(
          async () =>
            !(await api("/api/personal/harness/conversations/" + managed.conversation.id)).conversation.activeRunId,
        );
        if (!(await page.locator("#sessionAssociateProject").isVisible()))
          await page.locator("#sessionInfoButton").click();
        await page.locator("#sessionAssociateProject").click();
        assert.equal(new URL(page.url()).searchParams.get("id"), a.id);
        assert.equal(await page.locator("#projectDialog").evaluate((dialog) => dialog.open), false);
        const unbound = await api("/api/personal/harness/conversations", { runtimeId: "grok-local" }),
          unboundId = "harness:" + unbound.conversation.id,
          unboundPath = "/api/personal/harness/conversations/" + unbound.conversation.id;
        assert.equal(unbound.conversation.projectId, null);
        await navigate(app.base + "/task/" + encodeURIComponent(unboundId));
        await page.waitForFunction((id) => globalThis.__pandaForceDebug?.state.active?.id === id, unboundId);
        const before = await api(unboundPath),
          dialog = page.locator("#projectDialog"),
          submit = dialog.locator('[type="submit"]');
        const open = async () => {
          await page.locator("#sessionInfoButton").click();
          await page.locator("#sessionAssociateProject").click();
          await dialog.waitFor({ state: "visible" });
          await page.locator("#associationProject").selectOption(b.id);
        };
        await open();
        let first = true,
          release;
        let saves = 0;
        await page.route("**/api/projects/assign", async (route) => {
          saves++;
          if (first) {
            first = false;
            await new Promise((resolve) => {
              release = resolve;
            });
            return route.fulfill({
              status: 503,
              json: { messageId: "errors.couldNotUpdateProject", error: "Unavailable fixture" },
            });
          }
          await route.continue();
        });
        await submit.click();
        await page.waitForFunction(
          () => document.querySelector("#projectAssociationForm").getAttribute("aria-busy") === "true",
        );
        assert(await submit.isDisabled());
        await dialog.locator("form").evaluate((form) => form.requestSubmit());
        assert.equal(saves, 1);
        release();
        await dialog.locator(".project-error:visible").waitFor();
        assert.equal(await page.locator("#associationProject").inputValue(), b.id);
        assert(await dialog.locator(".project-error").evaluate((el) => el === document.activeElement));
        await page.screenshot({ path: join(out, "retry-" + suffix + ".png") });
        await submit.click();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(saves, 2);
        await waitFor(async () =>
          (await api("/api/projects")).assignments.some((s) => s.id === unboundId && s.projectId === b.id),
        );
        await page.waitForLoadState("networkidle");
        await page.reload();
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
        await page.waitForFunction(
          (name) => document.querySelector("#sessionHeadingProject")?.textContent === name,
          b.name,
        );
        const after = await api(unboundPath);
        assert.equal(after.conversation.cwd, before.conversation.cwd);
        assert.deepEqual(after.messages, before.messages);
        cat = await api("/api/projects");
        for (const projectId of [a.id, null]) {
          const denied = await context.request.post(app.base + "/api/projects/assign", {
            headers: { Origin: app.base },
            data: { projectId, sessionIds: [unboundId], revision: cat.revision },
          });
          assert.equal(denied.status(), 409, await denied.text());
          assert.equal((await denied.json()).messageId, "projects.sessionProjectLocked");
        }
        assert.deepEqual(await api("/api/projects"), cat);
        const title = "代码质量审查 " + suffix;
        await api("/api/personal/harness/conversations/" + managed.conversation.id, { title }, "PATCH");
        const refreshed = await api("/api/projects");
        assert.equal(refreshed.assignments.find((item) => item.id === id)?.name, title);
        await navigate(app.base + "/project?id=" + a.id + "&tab=sessions");
        await page.locator(`.wb-task-row[data-id="${id}"] .wb-task-title`).filter({ hasText: title }).waitFor();
        await page.locator('[data-wb="project-link"]').click();
        await page.waitForFunction(
          () => document.querySelector("#projectAssociationForm")?.getAttribute("aria-busy") === "false",
        );
        assert.equal(await dialog.locator(`input[value="${unboundId}"]`).count(), 0);
        assert.equal(await dialog.locator(`input[value="${id}"]`).count(), 0);
        await page.keyboard.press("Escape");
        if (locale === "en") {
          const n = await api("/api/rpc", {
              id: crypto.randomUUID(),
              method: "thread/start",
              params: { cwd: app.alpha },
            }),
            nativeId = n.result.thread.id;
          cat = await api("/api/projects");
          await api("/api/projects/assign", { projectId: b.id, sessionIds: [nativeId], revision: cat.revision });
          const nativeCatalog = await api("/api/projects");
          for (const projectId of [a.id, null]) {
            const denied = await context.request.post(app.base + "/api/projects/assign", {
              headers: { Origin: app.base },
              data: { projectId, sessionIds: [nativeId], revision: nativeCatalog.revision },
            });
            assert.equal(denied.status(), 409, await denied.text());
            assert.equal((await denied.json()).messageId, "projects.sessionProjectLocked");
          }
          await navigate(app.base + "/task/" + nativeId);
          await page.waitForFunction((id) => globalThis.__pandaForceDebug?.state.active?.id === id, nativeId);
          await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
          await page.locator("#prompt").fill("Keep imported draft");
          const assignmentRequests = saves;
          const importResponse = page.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/personal/harness/import",
          );
          await page.locator("#harnessButton").click();
          await page.locator('[data-harness-select="grok-local"]').click();
          const response = await importResponse;
          assert.equal(response.status(), 201, await response.text());
          const { conversation } = await response.json();
          assert.equal(conversation.projectId, b.id);
          assert.equal(conversation.cwd, app.alpha);
          await page.locator("#harnessMenu").waitFor({ state: "hidden" });
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.active?.id?.startsWith("harness:"));
          const imported = await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id);
          assert.equal(imported, "harness:" + conversation.id);
          assert((await api("/api/projects")).assignments.some((s) => s.id === imported && s.projectId === b.id));
          assert.equal(saves, assignmentRequests, "Opening the imported session must not send another assignment");
          assert.equal(await page.locator("#prompt").inputValue(), "Keep imported draft");
        }
        assert.deepEqual(errors, []);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        await page.screenshot({ path: join(out, "associated-" + suffix + ".png") });
        records.push({
          locale,
          width,
          autoAssignment: true,
          firstAssociation: true,
          movesAndUnlinksRejected: true,
          managedPicker: true,
          failedSaveRetry: true,
          duplicateSubmitCoalesced: true,
          historyAndCwdPreserved: true,
          nativeImportAssociation: locale === "en",
        });
      } catch (error) {
        if (page) {
          await page.screenshot({ path: join(out, "failure-" + suffix + ".png") });
          await writeFile(
            join(out, "failure-" + suffix + ".txt"),
            String(error) + "\n" + (await page.locator("body").innerText()),
          );
        }
        throw error;
      } finally {
        await context.close();
        await browser.close();
      }
    }
  await writeFile(join(out, "result.json"), JSON.stringify({ passed: true, records }, null, 2));
  console.log(JSON.stringify({ passed: true, cases: records.length }));
} finally {
  await app.dispose();
}
