import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture({ freshAdministrator: true, startupTimeoutMs: 60_000 });
let initialized = false;
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 390, "zh-CN"],
  ]) {
    const browser = await engine.launch();
    const slowConflict = Promise.withResolvers();
    const slowSuccess = Promise.withResolvers();
    const slowPage = Promise.withResolvers();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 880 },
        locale,
        isMobile: engine === webkit,
        hasTouch: engine === webkit,
      });
      const api = async (path, data) => {
        const response =
          data === undefined
            ? await context.request.get(app.base + path)
            : await context.request.post(app.base + path, { data, headers: { Origin: app.base } });
        assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
        return response.json();
      };
      await api(initialized ? "/api/auth/login" : "/api/auth/setup", {
        username: "fixture-admin",
        password: "Catalog-recovery-fixture-123",
      });
      initialized = true;
      if ((await api("/api/system/database")).initialChoiceRequired)
        await api("/api/system/database/selection", { driver: "sqlite" });
      const makeProject = (suffix, name) => {
        const code = "gallery-recovery-" + width + "-" + suffix;
        return app.legacyProject({ code, name }).projects.find((item) => item.code === code);
      };
      const first = makeProject("a", "Starting gallery");
      const second = makeProject("b", "Destination gallery");
      const sourceImage = await context.request.post(
        app.base +
          "/api/creative-assets/import?" +
          new URLSearchParams({
            project: second.id,
            kind: "image",
            title: "Discarded page image",
            name: "fixture.webp",
            locale,
            id: "c-" + crypto.randomUUID(),
            operationId: crypto.randomUUID(),
          }),
        {
          data: Buffer.from(await Bun.file("public/assets/skill-cover-science-illustration-v1.webp").arrayBuffer()),
          headers: { Origin: app.base, "content-type": "application/octet-stream" },
        },
      );
      assert.equal(sourceImage.status(), 201, await sourceImage.text());
      const { asset } = await sourceImage.json();
      const page = await context.newPage();
      const conflicts = Promise.withResolvers();
      const creationStarted = Promise.withResolvers();
      const pageStarted = Promise.withResolvers();
      const heading = page.locator(".project-overview-heading h1");
      const menu = page.locator(".project-create-menu > summary");
      const newDocument = page.locator("[data-creative-new]");
      const retry = page.locator("[data-creative-retry]");
      const destinationRequests = [];
      let documentId;
      let failList = false;
      let testPagination = false;
      let malformedPage = true;
      let documentsCreated = 0;
      await page.route(
        (url) => url.pathname === "/api/project-document-tree/documents",
        async (route) => {
          const input = route.request().postDataJSON();
          if (input.projectId !== first.id) return route.continue();
          documentsCreated++;
          if (documentsCreated === 1) {
            conflicts.resolve();
            await slowConflict.promise;
            return route.fulfill({ status: 409, json: { error: "fixture-conflict" } });
          }
          const response = await route.fetch();
          assert.equal(response.status(), 201, await response.text());
          documentId = (await response.json()).operation.documentId;
          creationStarted.resolve();
          await slowSuccess.promise;
          return route.fulfill({ response });
        },
      );
      await page.route(
        (url) => url.pathname === "/api/creative-assets",
        async (route) => {
          const url = new URL(route.request().url());
          if (url.searchParams.get("project") === second.id) {
            destinationRequests.push(url);
            if (testPagination) {
              if (url.searchParams.get("cursor") === "slow-page") {
                if (malformedPage) {
                  malformedPage = false;
                  return route.fulfill({ json: { assets: null, nextCursor: null } });
                }
                pageStarted.resolve();
                await slowPage.promise;
                await route.fulfill({ json: { assets: [asset], nextCursor: null } }).catch(() => undefined);
                return;
              }
              return route.fulfill({
                json: { assets: [], nextCursor: url.searchParams.has("kind") ? null : "slow-page" },
              });
            }
          }
          if (url.searchParams.get("project") === first.id && failList) {
            failList = false;
            return route.fulfill({ json: { assets: null, nextCursor: null } });
          }
          return route.continue();
        },
      );
      const waitProject = async (project) => {
        await heading.getByText(project.name, { exact: true }).waitFor();
        await page.waitForFunction(
          () => document.querySelector("[data-creative-grid]")?.getAttribute("aria-busy") === "false",
        );
      };
      const navigate = (project) =>
        page.evaluate((id) => {
          history.pushState(null, "", "/project?" + new URLSearchParams({ id }));
          window.dispatchEvent(new PopStateEvent("popstate"));
        }, project.id);
      const clickCreate = async () => {
        await menu.click();
        await newDocument.click();
      };
      const settleView = () =>
        page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

      await page.goto(app.base + "/project?id=" + first.id, { waitUntil: "domcontentloaded" });
      await waitProject(first);
      await clickCreate();
      await conflicts.promise;
      await navigate(second);
      await waitProject(second);
      const requestsBeforeConflict = destinationRequests.length;
      assert(requestsBeforeConflict > 0);
      const conflict = page.waitForResponse(
        (response) => response.url().endsWith("/api/project-document-tree/documents") && response.status() === 409,
      );
      slowConflict.resolve();
      await conflict;
      await settleView();
      assert.equal(
        destinationRequests.length,
        requestsBeforeConflict,
        "a late conflict from another project must not refresh this gallery",
      );

      failList = true;
      await navigate(first);
      await waitProject(first);
      await retry.waitFor();
      await clickCreate();
      await creationStarted.promise;
      await retry.click();
      await retry.waitFor({ state: "hidden" });
      await waitProject(first);
      slowSuccess.resolve();
      await page.waitForURL((url) => url.searchParams.get("document") === documentId);
      await page.locator('.document-rich-content[contenteditable="true"]').waitFor();
      assert.equal(documentsCreated, 2);

      testPagination = true;
      await navigate(second);
      await waitProject(second);
      const more = page.locator("[data-creative-more]");
      await more.click();
      await retry.waitFor();
      await waitProject(second);
      assert(await more.isEnabled(), "an invalid page must release the pagination control");
      await more.click();
      await pageStarted.promise;
      const oldPageCancelled = page.waitForEvent("requestfailed", {
        predicate: (request) => new URL(request.url()).searchParams.get("cursor") === "slow-page",
      });
      if (engine === webkit) await page.locator("#projectCreationCategory").selectOption("image");
      else await page.locator('.project-creation-strip [data-creative-filter="image"]').click();
      await oldPageCancelled;
      await waitProject(second);
      assert(destinationRequests.some((url) => url.searchParams.get("kind") === "image"));
      slowPage.resolve();
      await settleView();
      await more.waitFor({ state: "hidden" });
      assert.equal(await page.locator('[data-creative-asset="' + asset.id + '"]').count(), 0);
      console.log(locale + " creative catalogue fences departed creates, same-page creates and cancelled pages");
    } finally {
      slowConflict.resolve();
      slowSuccess.resolve();
      slowPage.resolve();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
