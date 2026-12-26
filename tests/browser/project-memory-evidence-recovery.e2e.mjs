import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const app = await createAppFixture({
  applicationMemory: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 60000,
});
const evidence = ".artifacts/project-memory-evidence-recovery";
const browsers = [];
await mkdir(evidence, { recursive: true });

async function api(context, path, method = "GET", data) {
  const response = await context.request.fetch(app.base + path, { method, data, headers: { Origin: app.base } });
  assert(response.ok(), `${response.status()} for ${path}`);
  return response.json();
}

async function holdExcerpt(page, message) {
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const matches = (url) =>
    url.pathname.endsWith("/memory-source") &&
    url.searchParams.get("message") === message &&
    !url.searchParams.has("view");
  await page.route(
    matches,
    async (request) => {
      await release.promise;
      try {
        await request.fulfill({ json: { text: "Late excerpt from the old request" } });
      } catch {
        // Closing the old source can abort its network request before it reaches the reply.
      } finally {
        finished.resolve();
      }
    },
    { times: 1 },
  );
  return {
    started: page.waitForRequest((request) => matches(new URL(request.url()))),
    cancellation: () =>
      page.waitForEvent("requestfailed", {
        predicate: (request) => matches(new URL(request.url())),
        timeout: 8000,
      }),
    release: release.resolve,
    finished: finished.promise,
  };
}

try {
  browsers.push(await chromium.launch(), await webkit.launch());
  const auth = await browsers[0].newContext();
  await app.signIn(auth);
  const { revision } = await api(auth, "/api/projects");
  const created = await api(auth, "/api/projects", "POST", {
    revision,
    name: "Evidence recovery",
    code: "evidence-recovery",
    operationId: crypto.randomUUID(),
  });
  const project = created.projects.find(({ code }) => code === "evidence-recovery");
  assert(project);
  const endpoint = "/api/projects/" + project.id;
  await api(auth, endpoint + "/memory-policy", "PATCH", {
    revision: 0,
    write: true,
    recall: true,
    model: { enabled: true, selection: { runtimeId: "codex", model: "gpt-fixture", effort: "medium" } },
  });
  const sessions = "/api/personal/harness/conversations";
  for (const [text, count] of [
    ["As a Taipei-based architecture consultant, dumplings and noodles are my favorites.", 3],
    ["The Taipei transit checklist depends on the confirmed architecture role.", 4],
  ]) {
    const { conversation } = await api(auth, sessions, "POST", { runtimeId: "codex", projectId: project.id });
    await api(auth, sessions + "/" + conversation.id + "/runs", "POST", { text, requestId: crypto.randomUUID() });
    await waitFor(
      async () => (await api(auth, endpoint + "/memory-terrain?view=overview")).places.length === count,
      25000,
    );
  }
  const overview = await api(auth, endpoint + "/memory-terrain?view=overview");
  const profile = overview.places.find(({ entry }) => entry.title === "Profile").entry;
  const transit = overview.places.find(({ entry }) => entry.title === "Transit checklist").entry;
  const [profileSource] = profile.sources;
  const [transitSource] = transit.sources;
  assert.notEqual(profileSource.messageId, transitSource.messageId);
  const excerpt = (source) =>
    api(
      auth,
      endpoint +
        "/memory-source?" +
        new URLSearchParams({ message: source.messageId, conversation: source.conversationId }),
    );
  const profileText = (await excerpt(profileSource)).text;
  const transitText = (await excerpt(transitSource)).text;
  await auth.close();

  for (const [browser, width, locale] of [
    [browsers[0], 1440, "en"],
    [browsers[1], 390, "zh-CN"],
    [browsers[1], 390, "zh-HK"],
    [browsers[1], 320, "zh-TW"],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      locale,
      reducedMotion: "reduce",
      hasTouch: width < 760,
    });
    try {
      await app.signIn(context);
      await context.addInitScript((locale) => localStorage.setItem("panda-force-locale", locale), locale);
      const page = await context.newPage();
      const route =
        "/project?" +
        new URLSearchParams({ id: project.id, tab: "memory", mapLayout: "focus", hops: "2", place: profile.id });
      await page.goto(app.base + route);
      const detail = page.locator("[data-memory-place-detail]");
      const source = (message) => detail.locator('[data-memory-source-message="' + message + '"]');
      const first = source(profileSource.messageId);
      await first.locator("summary").waitFor();
      const collapse = await holdExcerpt(page, profileSource.messageId);
      try {
        await first.locator("summary").click();
        await collapse.started;
        const cancelled = collapse.cancellation();
        await first.locator("summary").click();
        await cancelled;
        await first.locator("blockquote").waitFor({ state: "hidden" });
        await first.locator("summary").click();
        await first.locator("blockquote").getByText(profileText, { exact: true }).waitFor();
        collapse.release();
        await collapse.finished;
        assert.equal(await first.locator("blockquote").textContent(), profileText);
      } finally {
        collapse.release();
      }
      await first.locator("summary").click();
      const pivot = await holdExcerpt(page, profileSource.messageId);
      try {
        await first.locator("summary").click();
        await pivot.started;
        await detail.locator('[data-memory-related="' + transit.id + '"]').press("Enter");
        await page.locator('[data-memory-place="' + transit.id + '"][data-memory-depth="0"]').waitFor();
        const current = source(transitSource.messageId);
        await current.locator("summary").click();
        await current.locator("blockquote").getByText(transitText, { exact: true }).waitFor();
        pivot.release();
        await pivot.finished;
        assert.equal(await current.locator("blockquote").textContent(), transitText);
        const sourceUrl = new URL(await current.locator("a").getAttribute("href"), app.base);
        assert.equal(sourceUrl.searchParams.get("mapLayout"), "focus");
        assert.equal(sourceUrl.searchParams.get("hops"), null);
        assert.equal(await page.locator('[data-memory-hops="2"]').getAttribute("aria-pressed"), "true");
        assert.equal(sourceUrl.searchParams.get("memoryMessage"), transitSource.messageId);
        await page.screenshot({ path: `${evidence}/${locale}.png`, animations: "disabled" });
      } finally {
        pivot.release();
      }
    } finally {
      await context.close();
    }
  }
  console.log("Memory evidence stayed current across delayed collapse, reopen and map pivots in four locales.");
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  await app.dispose();
}
