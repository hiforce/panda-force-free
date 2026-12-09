import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
const output = ".artifacts/session-default-workspace";
await mkdir(output, { recursive: true });
const checks = [];
for (const [engine, width] of [
  [chromium, 1440],
  [webkit, 390],
]) {
  const fixture = await createAppFixture({ startupTimeoutMs: 60_000 });
  const browser = await engine.launch({ headless: true, ...(width > 600 ? { args: ["--no-sandbox"] } : {}) });
  try {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "en" });
    await fixture.signIn(context);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // A stale persisted browser folder is repaired before starting a fresh session.
    await rm(fixture.beta, { recursive: true, force: true });
    await context.addInitScript((cwd) => {
      if (window.top === window) localStorage.setItem("panda-force-project", cwd);
    }, fixture.beta);
    await page.goto(fixture.base + "/new");
    await page.waitForFunction(
      (cwd) =>
        globalThis.__pandaForceDebug?.state.workspaceContext?.cwd === cwd &&
        localStorage.getItem("panda-force-project") === cwd,
      fixture.alpha,
    );
    checks.push(`${width}: removed persisted working folder recovers to default`);
    console.log(checks.at(-1));
    await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
    await page.screenshot({ path: `${output}/${width}-default.png` });

    // Historical conversations retain their original cwd; the session-list New action must not inherit it.
    await page.evaluate(() => globalThis.__pandaForceDebug.workbench.navigate("/task/old-beta"));
    await page.waitForFunction(
      (cwd) =>
        globalThis.__pandaForceDebug?.state.active?.id === "old-beta" &&
        globalThis.__pandaForceDebug?.state.workspaceContext?.cwd === cwd,
      fixture.beta,
    );
    await page.evaluate(() => globalThis.__pandaForceDebug.workbench.navigate("/tasks"));
    await page.locator(".wb-session-create").click();
    await page.waitForURL((url) => url.pathname === "/new" && !url.searchParams.has("project"));
    await page.waitForFunction(
      (cwd) => globalThis.__pandaForceDebug?.state.workspaceContext?.cwd === cwd,
      fixture.alpha,
    );
    assert.equal(await page.locator("#sessionProjectSelect").inputValue(), "");
    assert.equal(await page.evaluate(() => localStorage.getItem("panda-force-project")), fixture.alpha);
    await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.models.length > 0);
    await page.locator("#prompt").fill("Start in the default working directory");
    await page.locator("#sendButton").click();
    await page.waitForURL("**/task/**");
    assert.equal(
      fixture
        .calls()
        .filter((item) => item.method === "thread/start")
        .at(-1).params.cwd,
      fixture.alpha,
    );
    checks.push(`${width}: Sessions > New resets a removed historical workspace and sends in the configured default`);
    console.log(checks.at(-1));

    const snapshot = await (await context.request.get(fixture.base + "/api/projects")).json();
    const response = await context.request.post(fixture.base + "/api/projects", {
      headers: { origin: fixture.base },
      data: { revision: snapshot.revision, name: "Workspace project", code: "workspace-project" },
    });
    assert(response.ok(), await response.text());
    const project = (await response.json()).projects.find((item) => item.code === "workspace-project");
    assert(project);
    await page.evaluate(
      (id) => globalThis.__pandaForceDebug.workbench.navigate("/project?id=" + id + "&tab=sessions"),
      project.id,
    );
    await page.locator('[data-wb="project-new"]').click();
    await page.waitForURL((url) => url.pathname === "/new" && url.searchParams.get("project") === project.id);
    await page.waitForFunction(
      (cwd) => globalThis.__pandaForceDebug?.state.workspaceContext?.cwd === cwd,
      project.workspace.path,
    );
    assert.equal(await page.locator("#sessionProjectSelect").inputValue(), project.id);
    await page.locator("#prompt").fill("Start in this managed project");
    await page.locator("#sendButton").click();
    await page.waitForURL("**/task/**");
    assert.equal(
      fixture
        .calls()
        .filter((item) => item.method === "thread/start")
        .at(-1).params.cwd,
      project.workspace.path,
    );
    checks.push(`${width}: explicitly selected project creates in its managed directory`);
    console.log(checks.at(-1));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fixture.dispose();
  }
}
await writeFile(`${output}/checks.json`, JSON.stringify(checks, null, 2) + "\n");
