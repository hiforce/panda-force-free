import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

async function verifyIndexWriteScope(page, view, project) {
  const writes = [];
  const scope = view.locator("[data-scope-project]");
  const form = view.locator("[data-index-form]");
  const fieldset = form.locator("fieldset");
  const include = form.locator('[name="pf-search-include"]');
  const save = form.locator('[type="submit"]');
  const notice = view.locator("[data-search-notice]");
  await page.route("**/api/search/settings", async (route) => {
    const response = Promise.withResolvers();
    writes.push({ body: route.request().postDataJSON(), response });
    await route.fulfill(await response.promise);
  });
  const select = async (value) => {
    await scope.selectOption(value);
    await waitFor(async () => !(await fieldset.isDisabled()));
  };
  const submit = async () => {
    const index = writes.length;
    await save.click();
    return waitFor(() => writes[index]);
  };
  const complete = async (write, status, json) => {
    write.response.resolve({ status, json });
    await waitFor(async () => (await view.getAttribute("aria-busy")) === null);
  };
  try {
    await select(project);
    await form.locator("details > summary").click();
    await include.fill("submitted");
    const first = await submit();
    assert.equal(first.body.project, project);
    assert.deepEqual(first.body.settings.include, ["submitted"]);

    await select("personal");
    await include.fill("different scope");
    await select(project);
    await include.fill("reopened scope draft");
    await complete(first, 200, { revision: first.body.revision + 1 });
    assert.equal(await include.inputValue(), "reopened scope draft");
    assert.equal(await notice.innerText(), "");

    const second = await submit();
    assert.equal(second.body.revision, first.body.revision);
    assert.deepEqual(second.body.settings.include, ["reopened scope draft"]);
    const revised = second.body.revision + 1;
    await include.fill("later edit");
    await complete(second, 200, { revision: revised });
    assert.equal(await include.inputValue(), "later edit");

    const malformed = await submit();
    assert.equal(malformed.body.revision, revised);
    await include.fill("preserve on invalid response");
    await complete(malformed, 200, {});
    assert.match(await notice.innerText(), /unavailable|不可用/);
    assert.equal(await include.inputValue(), "preserve on invalid response");

    const retry = await submit();
    assert.equal(retry.body.revision, revised);
    assert.deepEqual(retry.body.settings.include, ["preserve on invalid response"]);
    await complete(retry, 409, { code: "conflict" });
    assert.match(await notice.innerText(), /settings changed|设置已变化/);
    assert.equal(await include.inputValue(), "preserve on invalid response");
  } finally {
    for (const { response } of writes) response.resolve({ status: 409, json: { code: "conflict" } });
    await page.unroute("**/api/search/settings");
  }
}

async function verifyAnalyzerMount(page, view) {
  const reviews = [];
  const input = view.locator("[data-analyzer-file]");
  await page.route("**/api/search/analyzers/review", async (route) => {
    const body = route.request().postDataJSON();
    reviews.push(body.name);
    await route.fulfill({ json: { digest: body.name, packages: [], origin: { name: body.name } } });
  });
  try {
    await page.evaluate(() => {
      const readText = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== "obsolete.json") return readText.call(this);
        return new Promise((resolve) => {
          window.finishPreviousAnalyzerFile = () => resolve("{}");
        });
      };
    });
    const readFile = (name) => input.setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from("{}") });
    await readFile("obsolete.json");
    await waitFor(() => page.evaluate(() => typeof window.finishPreviousAnalyzerFile === "function"));
    for (const path of ["general-settings", "search-settings"]) {
      await page
        .locator(`[data-settings-page="${path}"]`)
        .first()
        .evaluate((button) => button.click());
      await page.waitForURL((url) => url.pathname === "/settings/" + path);
    }
    await input.waitFor();
    await page.evaluate(() => window.finishPreviousAnalyzerFile());
    await readFile("current.json");
    await view.locator("[data-analyzer-install]").waitFor();
    assert.match(await view.locator("[data-analyzer-review]").innerText(), /current\.json/);
    assert.deepEqual(reviews, ["current.json"]);
  } finally {
    await page.unroute("**/api/search/analyzers/review");
  }
}

const app = await createAppFixture(),
  out = ".artifacts/search-progress";
await mkdir(out, { recursive: true });
try {
  for (const [engine, width, locale, theme] of [
    [chromium, 1440, "en", "silk"],
    [webkit, 390, "zh-CN", "aurora"],
  ]) {
    const browser = await engine.launch({ headless: true }),
      context = await browser.newContext({ viewport: { width, height: 960 }, locale });
    try {
      await context.addInitScript((theme) => {
        if (/^https?:$/.test(location.protocol)) localStorage.setItem("panda-force-theme", theme);
      }, theme);
      await app.signIn(context);
      const api = async (path, data, method = data ? "post" : "get") => {
        const response = await context.request[method](app.base + path, {
          data,
          headers: { ...app.headers, Origin: app.base },
        });
        assert.ok(response.ok(), path + ": " + (await response.text()));
        return response.json();
      };
      const catalog = await api("/api/projects"),
        created = await api("/api/projects", {
          code: "progress-" + width,
          name: "Index progress",
          revision: catalog.revision,
        }),
        project = created.projects.find((p) => p.code === "progress-" + width),
        settings = {
          enabled: true,
          fulltext: true,
          vector: false,
          analyzer: "panda.english@1.0.0",
          include: [],
          exclude: [],
          knowledge: { mode: "manual", documents: [], subtrees: [], exclude: [] },
        };
      await api("/api/search/settings", { project: project.id, source: "builtin", settings, revision: 0 }, "put");
      const statusPath = "/api/search/status?" + new URLSearchParams({ project: project.id, source: "builtin" });
      await waitFor(async () => (await api(statusPath)).state === "ready");
      const original = await api(statusPath);
      assert.equal(original.progress.phase, "ready");
      const page = await context.newPage(),
        errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        app.base +
          "/settings/search-settings?" +
          new URLSearchParams({ indexProject: project.id, indexSource: "builtin" }),
      );
      const view = page.locator('[data-settings-view="search-settings"]'),
        progress = view.locator("[data-index-progress]");
      await waitFor(async () => !(await view.locator("[data-index-rebuild]").isDisabled()));
      assert.equal(await view.locator("[data-scope-project]").inputValue(), project.id);
      const rebuilt = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/search/rebuild");
      await view.locator("[data-index-rebuild]").click();
      assert.ok((await rebuilt).ok());
      await waitFor(async () => (await api(statusPath)).state === "ready");
      const completed = await api(statusPath);
      assert.notEqual(completed.progress.job, original.progress.job);
      assert.equal(completed.progress.phase, "ready");
      assert.ok(completed.progress.finishedAt >= completed.progress.startedAt);

      // Provider and durable-job behavior is verified separately; these explicit staged responses exercise rendering and reload.
      let phase = "text",
        vectorOnlyReady = false;
      await page.route("**/api/search/status?**", async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get("project") !== project.id) return route.continue();
        await route.fulfill({
          json: {
            ...completed,
            state: vectorOnlyReady ? "ready" : "running",
            ready: vectorOnlyReady,
            documentCount: vectorOnlyReady ? 0 : completed.documentCount,
            settings: vectorOnlyReady ? { ...completed.settings, fulltext: false, vector: true } : completed.settings,
            progress: {
              ...completed.progress,
              phase: vectorOnlyReady ? "ready" : phase,
              completed: vectorOnlyReady ? 0 : 12,
              total: vectorOnlyReady || phase === "reading" ? null : 80,
              finishedAt: vectorOnlyReady ? completed.progress.finishedAt : null,
            },
          },
        });
      });
      await page.reload();
      await progress.locator('progress[value="12"][max="80"]').waitFor();
      assert.equal(await view.locator("[data-index-rebuild]").isDisabled(), true);
      assert.match(await progress.innerText(), /12.*80/);
      assert.equal(await view.locator("[data-scope-project]").inputValue(), project.id);
      await progress.scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + "/text-" + width + ".png" });
      phase = "reading";
      await waitFor(async () => !(await progress.locator("progress").getAttribute("value")));
      await page.screenshot({ path: out + "/reading-" + width + ".png" });
      await page.setViewportSize({ width: width === 390 ? 320 : 767, height: 960 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      vectorOnlyReady = true;
      await page.setViewportSize({ width, height: 960 });
      await page.reload();
      const status = view.locator("[data-scope-status]");
      await waitFor(async () => /ready|就绪/i.test(await status.innerText()));
      assert.doesNotMatch(
        await status.innerText(),
        /\b0\b/,
        "Disabled full-text counts must not portray vector-only knowledge as an empty index",
      );
      await status.scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + "/vector-only-" + width + ".png" });
      await view.locator("[data-scope-project]").selectOption("personal");
      await waitFor(async () => (await progress.innerText()).trim() === "");
      await verifyIndexWriteScope(page, view, project.id);
      await verifyAnalyzerMount(page, view);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
