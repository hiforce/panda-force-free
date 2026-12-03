import { openComposerSettings } from "../support/composer-settings.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const out = process.env.PANDA_HARNESS_SWITCH_PROOF || ".artifacts/harness-switch-latency";
await mkdir(out, { recursive: true });
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  extraEnvironment: ({ dir }) => {
    const account = join(dir, "grok-account");
    mkdirSync(account, { recursive: true });
    writeFileSync(
      join(account, "auth.json"),
      JSON.stringify({ fixture: { access_token: "fixture-only", sessionDelayMs: 1200 } }),
    );
    const antigravity = join(dir, "antigravity-account");
    mkdirSync(antigravity, { recursive: true });
    writeFileSync(join(antigravity, "signed-in"), "");
    return {
      PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES: JSON.stringify([
        {
          id: "antigravity",
          name: "Antigravity CLI",
          accountHome: antigravity,
          command: resolve("tests/support/antigravity-acp-fixture.mjs"),
        },
      ]),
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
  for (const locale of (process.env.PANDA_HARNESS_SWITCH_LOCALES || "en,zh-CN,zh-HK,zh-TW").split(","))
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
      let id = "";
      try {
        await context.addInitScript((locale) => {
          if (/^https?:$/.test(location.protocol)) localStorage.setItem("panda-force-locale", locale);
        }, locale);
        await app.signIn(context);
        const api = async (path, body, method = "POST") => {
          const response = await context.request.fetch(app.base + path, {
            method,
            headers: { Origin: app.base },
            data: body,
          });
          assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
          return response.json();
        };
        const created = await api("/api/harness-runtimes", {
          name: "Grok " + suffix,
          profileId: "grok-local",
          enabled: true,
          access: "administrators",
          defaultModel: null,
          defaultEffort: null,
        });
        id = created.runtimes.find((runtime) => runtime.name === "Grok " + suffix).id;
        page = await context.newPage();
        page.setDefaultTimeout(20000);
        const errors = [],
          requests = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (url.pathname === "/api/model-catalog" && url.searchParams.get("runtimeId") === id)
            requests.push(request.url());
        });
        await page.goto(app.base + "/new");
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
        const draft = "Preserve this draft while switching " + suffix;
        await page.locator("#prompt").fill(draft);
        const trigger = page.locator("#harnessButton"),
          menu = page.locator("#harnessMenu"),
          target = menu.locator(`[data-harness-select="${id}"]`);
        const discoveryUrl = (url) => url.pathname === "/api/model-catalog" && url.searchParams.get("runtimeId") === id;
        let releaseDiscovery;
        let discoveryStarted;
        const coldDiscovery = new Promise((resolve) => {
          discoveryStarted = resolve;
        });
        await page.route(
          discoveryUrl,
          async (route) => {
            await new Promise((resolve) => {
              releaseDiscovery = resolve;
              discoveryStarted();
            });
            await route.continue();
          },
          { times: 1 },
        );
        const start = performance.now();
        await trigger.click();
        await target.click();
        await coldDiscovery;
        try {
          await menu.waitFor({ state: "hidden" });
          assert.equal(await trigger.getAttribute("aria-busy"), "false");
          assert.match(await trigger.getAttribute("aria-label"), /Grok/);
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "loading");
          await page.screenshot({ path: join(out, "loading-models-" + suffix + ".png") });
        } finally {
          releaseDiscovery();
        }
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
        const coldMs = Math.round(performance.now() - start);
        assert.equal(requests.length, 1, "Warm-up, selection and model projection must share one discovery");
        assert.equal(await page.locator("#prompt").inputValue(), draft);
        await trigger.click();
        await menu.locator('[data-harness-select="codex"]').click();
        await menu.waitFor({ state: "hidden" });
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
        const warmStart = performance.now();
        await trigger.click();
        await target.click();
        await menu.waitFor({ state: "hidden" });
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
        const warmMs = Math.round(performance.now() - warmStart);
        assert(warmMs < 1500, "Cached switching must not await the 1200ms ACP session handshake: " + warmMs);
        assert.equal(requests.length, 1);
        assert.equal(await page.locator("#prompt").inputValue(), draft);
        if (locale === "en") {
          const native = await api("/api/rpc", {
            id: crypto.randomUUID(),
            method: "thread/start",
            params: { cwd: app.alpha },
          });
          await page.goto(app.base + "/task/" + native.result.thread.id);
          await page.waitForFunction(
            (id) => globalThis.__pandaForceDebug?.state.active?.id === id,
            native.result.thread.id,
          );
          await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
          await page.locator("#prompt").fill(draft);
          await trigger.click();
          await target.click();
          await menu.waitFor({ state: "hidden" });
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.active?.id.startsWith("harness:"));
          const importedId = await page.evaluate(() => globalThis.__pandaForceDebug?.state.active.id);
          assert.equal(await page.locator("#prompt").inputValue(), draft);
          await trigger.click();
          await menu.locator('[data-harness-select="codex"]').click();
          await menu.waitFor({ state: "hidden" });
          assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug?.state.active.id), importedId);
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
          assert.match(await trigger.getAttribute("aria-label"), /Codex/);
          assert.equal(await page.locator("#prompt").inputValue(), draft);
          const catalog = await api("/api/model-catalog", undefined, "GET"),
            current = catalog.runtimes.find((runtime) => runtime.id === id);
          await api("/api/harness-runtimes/" + id, { ...current, name: "Grok retry " + suffix }, "PATCH");
          const updated = page.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/harness-runtimes",
          );
          await page.evaluate(() => dispatchEvent(new Event("panda-force:harness-runtimes-updated")));
          await updated;
          let failDiscovery;
          const failing = (route) =>
            new Promise((resolve) => {
              failDiscovery = resolve;
            }).then(() => route.abort("failed"));
          await page.route(discoveryUrl, failing, { times: 1 });
          const request = page.waitForRequest((request) => discoveryUrl(new URL(request.url())));
          const switched = page.waitForResponse(
            (response) =>
              response.request().method() === "PATCH" &&
              new URL(response.url()).pathname === "/api/personal/harness/conversations/" + importedId.slice(8),
          );
          await trigger.click();
          await target.click();
          await request;
          try {
            assert.equal((await switched).status(), 200);
            await menu.waitFor({ state: "hidden" });
            assert.match(await trigger.getAttribute("aria-label"), /Grok/);
            assert.equal(await trigger.getAttribute("aria-busy"), "false");
            assert.equal(await page.locator("#prompt").inputValue(), draft);
          } finally {
            failDiscovery();
          }
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "error");
          await page.locator("#persistentErrors .persistent-error").first().waitFor();
          await trigger.click();
          await menu.locator('[data-harness-select="codex"]').click();
          await menu.waitFor({ state: "hidden" });
          assert.match(await trigger.getAttribute("aria-label"), /Codex/);
          await trigger.click();
          await target.click();
          await menu.waitFor({ state: "hidden" });
          await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.modelLoadStatus === "ready");
          assert.match(await trigger.getAttribute("aria-label"), /Grok/);
          assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug?.state.active.id), importedId);
          assert.equal(await page.locator("#prompt").inputValue(), draft);
        }
        const workspace = join(dirname(app.alpha), "removed-workspace-" + suffix);
        await mkdir(workspace);
        const legacy = await api("/api/rpc", {
          id: crypto.randomUUID(),
          method: "thread/start",
          params: { cwd: workspace },
        });
        const threadId = legacy.result.thread.id;
        await page.goto(app.base + "/task/" + threadId);
        await page.waitForFunction((id) => globalThis.__pandaForceDebug?.state.active?.id === id, threadId);
        await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
        await page.locator("#prompt").fill(draft);
        const importResponse = () =>
          page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              new URL(response.url()).pathname === "/api/personal/harness/import",
          );
        const antigravity = menu.locator('[data-harness-select="antigravity"]');
        const parked = workspace + "-parked";
        const guidance = page.locator("#persistentErrors .persistent-error-body p").filter({ hasText: workspace });
        const unrelatedMessage = `Independent engine notice ${suffix}`;
        const unrelated = page
          .locator("#persistentErrors .persistent-error-body p")
          .filter({ hasText: unrelatedMessage });
        app.requestApproval({ method: "error", params: { id: suffix, message: unrelatedMessage } });
        await unrelated.waitFor();
        await rename(workspace, parked);
        try {
          const failed = importResponse();
          await trigger.click();
          await antigravity.click();
          const response = await failed;
          assert.equal(response.status(), 409, await response.text());
          assert.equal((await response.json()).code, "workspaceUnavailable");
          await guidance.waitFor();
          const localized = {
            en: "Your draft is saved.",
            "zh-CN": "草稿已保留。",
            "zh-HK": "草稿已保留。",
            "zh-TW": "草稿已保留。",
          };
          assert((await guidance.textContent()).includes("Antigravity CLI"));
          assert((await guidance.textContent()).includes(localized[locale]));
          assert.equal(await page.locator("#prompt").inputValue(), draft);
          assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug?.state.active.id), threadId);
          assert.match(await trigger.getAttribute("aria-label"), /Codex/);
          await page.screenshot({ path: join(out, "missing-workspace-" + suffix + ".png") });
        } finally {
          await rename(parked, workspace);
        }

        const retried = importResponse();
        await antigravity.click();
        assert.equal((await retried).status(), 201);
        await menu.waitFor({ state: "hidden" });
        await page.waitForFunction(() => globalThis.__pandaForceDebug?.state.active?.id.startsWith("harness:"));
        await guidance.waitFor({ state: "hidden" });
        assert.equal(await unrelated.isVisible(), true);
        assert.equal(await page.locator("#prompt").inputValue(), draft);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.deepEqual(errors, []);
        await page.screenshot({ path: join(out, "ready-" + suffix + ".png") });
        if (locale === "en") {
          await page.evaluate((id) => globalThis.__pandaForceDebug.openThread(id), threadId);
          await page.waitForFunction((id) => globalThis.__pandaForceDebug.state.active?.id === id, threadId);
          await page.locator("#prompt").fill("Draft before leaving the source session");
          const forwarded = Promise.withResolvers();
          const release = Promise.withResolvers();
          let imports = 0;
          const holdImport = async (route) => {
            imports++;
            const response = await route.fetch();
            forwarded.resolve(response);
            await release.promise;
            await route.fulfill({ response });
          };
          await page.route("**/api/personal/harness/import", holdImport);
          try {
            await trigger.focus();
            await trigger.press("Enter");
            await antigravity.focus();
            await antigravity.press("Enter");
            const first = await forwarded.promise;
            assert.equal(first.status(), 201);
            const firstImported = (await first.json()).conversation.id;
            await page.evaluate(() => globalThis.__pandaForceDebug.openThread("old-beta"));
            await page.waitForFunction(() => globalThis.__pandaForceDebug.state.active?.id === "old-beta");
            await page.evaluate((id) => globalThis.__pandaForceDebug.openThread(id), threadId);
            await page.waitForFunction((id) => globalThis.__pandaForceDebug.state.active?.id === id, threadId);
            release.resolve();
            await page.waitForFunction(
              () => document.querySelector("#harnessButton").getAttribute("aria-busy") === "false",
            );
            assert.equal(await page.evaluate(() => globalThis.__pandaForceDebug.state.active?.id), threadId);
            assert.equal(await page.locator("#prompt").inputValue(), "Draft before leaving the source session");
            assert.equal(await unrelated.isVisible(), true);
            if (width === 1440) {
              const targetRequested = Promise.withResolvers(),
                releaseTarget = Promise.withResolvers();
              const endpoint = `**/api/personal/harness/conversations/${firstImported}`;
              const holdTarget = async (route) => {
                targetRequested.resolve();
                await releaseTarget.promise;
                await route.continue();
              };
              await page.route(endpoint, holdTarget);
              try {
                await trigger.click();
                await antigravity.click();
                await targetRequested.promise;
                await page.evaluate(() => {
                  history.pushState({}, "", "/settings");
                  dispatchEvent(new PopStateEvent("popstate"));
                });
                await page.waitForFunction(() => document.body.dataset.workbenchPage === "settings");
                releaseTarget.resolve();
                await page.waitForFunction(
                  () => document.querySelector("#harnessButton").getAttribute("aria-busy") === "false",
                );
                assert.notEqual(
                  await page.evaluate(() => globalThis.__pandaForceDebug.state.active?.id),
                  `harness:${firstImported}`,
                );
                assert.match(await page.evaluate(() => location.pathname), /^\/settings(?:\/|$)/);
              } finally {
                releaseTarget.resolve();
                await page.unroute(endpoint, holdTarget);
              }
              await page.evaluate((id) => globalThis.__pandaForceDebug.openThread(id), threadId);
              await page.waitForFunction((id) => globalThis.__pandaForceDebug.state.active?.id === id, threadId);
            }
            await trigger.click();
            await antigravity.click();
            await page.waitForFunction(() => globalThis.__pandaForceDebug.state.active?.id.startsWith("harness:"));
            assert.equal(await page.locator("#prompt").inputValue(), "Draft before leaving the source session");
            assert.equal(imports, width === 1440 ? 3 : 2, "Retry checks the original source again");
            assert.equal(
              await page.evaluate(() => globalThis.__pandaForceDebug.state.active.id),
              `harness:${firstImported}`,
            );
          } finally {
            release.resolve();
            await page.unroute("**/api/personal/harness/import", holdImport);
          }
        }
        if (locale === "en") {
          await page.evaluate((id) => globalThis.__pandaForceDebug.openThread(id), threadId);
          await page.waitForFunction((id) => globalThis.__pandaForceDebug.state.active?.id === id, threadId);
          await page.locator("#prompt").fill("Draft retained by session settings");
          await openComposerSettings(page, "model");
          const settings = page.locator("#sessionSettingsDialog");
          const runtime = settings.locator('[name="session-runtime-runtime"]');
          await runtime.locator('option[value="antigravity"]').waitFor({ state: "attached" });
          await runtime.selectOption("antigravity");
          const save = settings.locator('button[type="submit"]');
          await rename(workspace, parked);
          try {
            await save.click();
            const inline = settings.locator("[data-settings-submit-error]");
            await inline.waitFor();
            assert((await inline.textContent()).includes(workspace));
            assert.equal(await guidance.isVisible(), false);
            await page.screenshot({ path: join(out, "settings-missing-workspace-" + suffix + ".png") });
          } finally {
            await rename(parked, workspace);
          }
          assert.equal(await runtime.inputValue(), "antigravity");
          await save.click();
          await settings.waitFor({ state: "hidden" });
          await page.waitForFunction(() => globalThis.__pandaForceDebug.state.active?.id.startsWith("harness:"));
          assert.equal(await page.locator("#prompt").inputValue(), "Draft retained by session settings");
          assert.equal(await guidance.isVisible(), false);
          assert.equal(await unrelated.isVisible(), true);
        }
        records.push({
          locale,
          width,
          coldMs,
          warmMs,
          coldDiscoveryRequests: 1,
          repeatedDiscoveryRequests: 0,
          switchedBeforeModelDiscovery: true,
          draftPreserved: true,
          failureRecovery: locale === "en",
          missingWorkspaceRecovery: true,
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
  console.log(JSON.stringify({ passed: true, records }));
} finally {
  await app.dispose();
}
