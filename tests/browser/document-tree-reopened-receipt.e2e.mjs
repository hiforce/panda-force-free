import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, devices, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture();

async function checkRestoredDetail(page, api, paths, project, tree, node) {
  const projectId = project.id;
  assert.equal((await api("/api/project-documents/capabilities?project=" + projectId)).storage, "files");
  await api(paths.tree + "/actions", {
    id: crypto.randomUUID(),
    action: "trash",
    projectId,
    treeVersion: tree.version,
    documentId: node.documentId,
    revision: node.document.revision,
  });
  await page.reload();
  await page.locator("#documentReadTitle").getByText("Current reading selection").waitFor();
  let restores = 0;
  await page.route("**" + paths.tree + "/actions", (route) => {
    if (route.request().postDataJSON().action === "restore") restores++;
    return route.continue();
  });
  const detail = /\/api\/project-documents\/editor\?/;
  await page.route(detail, (route) =>
    new URL(route.request().url()).searchParams.get("id") === node.documentId
      ? route.fulfill({ status: 503, json: { messageId: "documents.unavailable" } })
      : route.continue(),
  );
  await page.locator(".document-workspace-more summary").click();
  await page.locator('[data-authoring-action="trash"]').click();
  await page.locator('[data-trash-restore="' + node.documentId + '"]').click();
  await page.locator('#documentNotice[data-error="true"]').waitFor();
  assert.equal(restores, 1);
  assert.equal(await page.locator("#documentTreeStatus").isHidden(), true);
  const restored = await api(paths.tree + "?project=" + projectId);
  assert.equal(restored.nodes.filter((item) => item.documentId === node.documentId).length, 1);
  await page.unroute(detail);
  await page.locator('.document-tree-title[data-id="' + node.documentId + '"]').click();
  await page.locator("#documentReadTitle").getByText(node.document.title).waitFor();
  assert.equal(restores, 1);
}

try {
  const out = ".artifacts/document-tree-reopened-receipt";
  await mkdir(out, { recursive: true });
  for (const [engine, options] of [
    [chromium, { viewport: { width: 1440, height: 900 }, locale: "en" }],
    [webkit, { ...devices["iPhone 13"], locale: "zh-HK" }],
  ]) {
    const browser = await engine.launch();
    const release = Promise.withResolvers();
    try {
      const context = await browser.newContext(options);
      await app.signIn(context);
      const api = async (path, data) => {
        const reply = data
          ? await context.request.post(app.base + path, { headers: { Origin: app.base }, data })
          : await context.request.get(app.base + path);
        assert.ok(reply.ok(), await reply.text());
        return reply.json();
      };
      const paths = { tree: "/api/project-document-tree", create: "/api/project-document-tree/documents" };
      async function seedProject(code, title) {
        const { revision } = await api("/api/projects");
        const { projects } = await api("/api/projects", { name: code, code, revision });
        const project = projects.find((item) => item.code === code);
        const seeded = await api(paths.create, {
          id: crypto.randomUUID(),
          projectId: project.id,
          treeVersion: 0,
          title,
        });
        return { project, documentId: seeded.operation.documentId };
      }
      const first = await seedProject("receipt-first-" + engine.name(), "Current reading selection");
      const other = await seedProject("receipt-other-" + engine.name(), "Other project selection");
      const path = ({ project, documentId }) => "/documents?project=" + project.id + "&document=" + documentId;
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const go = (url) =>
        page.evaluate((path) => {
          history.pushState({ pandaForce: true }, "", path);
          dispatchEvent(new PopStateEvent("popstate"));
        }, url);
      const committed = Promise.withResolvers();
      const requests = [];
      await page.route("**" + paths.create, async (route) => {
        requests.push(route.request().postDataJSON());
        if (requests.length > 1) return route.abort("connectionreset");
        try {
          const response = await route.fetch();
          assert.ok(response.ok(), await response.text());
          committed.resolve(await response.json());
          await release.promise;
          await route.fulfill({ response });
        } catch (error) {
          committed.reject(error);
          throw error;
        }
      });

      await page.goto(app.base + path(first));
      await page.locator("#documentReadTitle").getByText("Current reading selection").waitFor();
      if (options.isMobile) {
        await page.locator('[data-authoring-action="reader-directory"]:visible').click();
        await page.locator(".authoring-directory-add > summary").click();
        await page.locator('[data-authoring-action="directory-new"]:visible').click();
      } else await page.locator('[data-authoring-action="new"]:visible').click();
      const receipt = await committed.promise;

      await go(path(other));
      await page.locator("#documentReadTitle").getByText("Other project selection").waitFor();
      await go(path(first));
      await page.locator("#documentReadTitle").getByText("Current reading selection").waitFor();
      if (options.isMobile) await page.locator('[data-authoring-action="reader-directory"]:visible').click();
      const retry = page.locator('[data-authoring-action="retry-tree"]:visible');
      await retry.waitFor();
      if (!options.isMobile) {
        const replayFailure = page.waitForEvent(
          "requestfailed",
          (request) => new URL(request.url()).pathname === paths.create,
        );
        await retry.click();
        await replayFailure;
        await retry.waitFor();
        assert.equal(await page.locator("#documentNotice").isHidden(), true);
      }
      await page.screenshot({ path: out + "/" + engine.name() + "-pending.png" });
      const search = page.locator("#documentSearch");
      await search.focus();
      const authoritative = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === paths.tree && url.searchParams.get("project") === first.project.id;
      });
      release.resolve();
      assert.equal((await authoritative).status(), 200);
      await retry.waitFor({ state: "hidden" });
      assert.equal(new URL(page.url()).searchParams.get("document"), first.documentId);
      assert.equal(await search.evaluate((input) => input === document.activeElement), true);
      assert.equal(await page.locator("#documentReadTitle").textContent(), "Current reading selection");
      assert.equal(requests.length, options.isMobile ? 1 : 2);
      assert.equal(requests[0].id, receipt.operation.id);
      if (!options.isMobile) assert.deepEqual(requests[1], requests[0]);
      const stored = await api(paths.tree + "?project=" + first.project.id);
      const created = stored.nodes.filter((node) => node.documentId === receipt.operation.documentId);
      assert.equal(created.length, 1);
      await page.screenshot({ path: out + "/" + engine.name() + "-confirmed.png" });
      if (!options.isMobile) await checkRestoredDetail(page, api, paths, first.project, stored, created[0]);
      assert.deepEqual(errors, []);
      console.log(engine.name() + ": an older receipt clears the exact pending action and preserves current focus");
    } finally {
      release.resolve();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
