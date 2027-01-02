import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { legacyMemoryPath } from "../../src/shared/project-memory/contracts.ts";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const proof = process.env.PANDA_SESSION_MEMORY_PROOF || ".artifacts/session-memory-inspector";
await mkdir(proof, { recursive: true });
const app = await createAppFixture({
  nativeInputHistory: true,
  applicationMemory: true,
  steerableCodex: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 60000,
});
const harness = "/api/personal/harness/conversations";
const legacy = legacyMemoryPath + "old-alpha";
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "zh-CN"],
    [webkit, 390, "en"],
    [chromium, 1440, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const mobile = width < 768;
      const context = await browser.newContext({
        viewport: { width, height: 880 },
        locale,
        isMobile: mobile,
        hasTouch: mobile,
      });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        localStorage.setItem("panda-force-locale", locale);
        localStorage.setItem("panda-force-theme", "aurora");
      }, locale);
      const request = (path, method = "GET", data) =>
        context.request.fetch(app.base + path, { method, data, headers: { Origin: app.base } });
      const api = async (path, method, data) => {
        const response = await request(path, method, data);
        assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
        return response.json();
      };
      if (locale === "zh-CN") {
        let { revision } = await api("/api/projects");
        const first = await api("/api/projects", "POST", {
          name: "Atlas Web",
          code: "atlas",
          revision,
          operationId: crypto.randomUUID(),
        });
        const atlas = first.projects.find((item) => item.code === "atlas");
        const second = await api("/api/projects", "POST", {
          name: "Other Project",
          code: "other-project",
          revision: first.revision,
          operationId: crypto.randomUUID(),
        });
        assert.equal((await request(legacy)).status(), 404);
        await api("/api/projects/assign", "POST", {
          projectId: atlas.id,
          sessionIds: ["old-alpha"],
          revision: second.revision,
        });
        assert.equal((await request(legacyMemoryPath + "old-beta")).status(), 404);
        assert.equal((await fetch(app.base + legacy)).status, 401);
      }
      const projects = (await api("/api/projects")).projects;
      const atlas = projects.find((item) => item.code === "atlas");
      const other = projects.find((item) => item.code === "other-project");
      const before = (await api(legacy)).entries.length;
      const page = await context.newPage();
      page.setDefaultTimeout(25000);
      await page.goto(app.base + "/task/old-alpha");
      await page.locator("#prompt").waitFor({ state: "visible" });
      if (locale === "zh-CN") {
        await page.locator("#prompt").fill("Project convention: check window = four business days");
        await page.locator("#sendButton").click();
        await waitFor(async () => (await api(legacy + "?preview=true")).candidates.length > 0, 20000);
        assert.deepEqual((await api(legacy)).entries, []);
      }
      const title = await page.locator("#workspaceContextHeader .thread-heading").innerText();
      const open = page.locator("#sessionInfoButton:visible, #sessionMobileSummary [data-session-action=open]:visible");
      await open.first().click();
      const card = page.locator("#sessionMemoryControl");
      const summary = card.locator("[data-memory-manual-count]");
      await summary.waitFor({ state: "visible" });
      assert((await summary.innerText()).includes(String(before)));
      assert.equal(await card.locator("a").count(), 0);
      assert.equal(await card.locator("[data-memory-control-settings]:visible").count(), Number(before > 0));
      const enable = card.locator("[data-memory-control-main]");
      assert(await enable.isVisible());
      if (locale === "zh-CN") assert.equal(await enable.getAttribute("aria-label"), "启用记忆");
      const manual = card.locator("[data-session-action='memory-legacy-save']");
      assert(await manual.isVisible());
      if (mobile) {
        const box = await manual.boundingBox();
        assert(box.width >= 44 && box.height >= 44);
      }
      await card.screenshot({ path: join(proof, "legacy-" + locale + "-" + width + ".png") });
      await manual.click();
      const popup = page.locator("#sessionMemoryDialog");
      const save = popup.locator('button[type="submit"]');
      if (mobile && locale === "en")
        await popup.screenshot({ path: join(proof, "dialog-" + locale + "-" + width + ".png") });
      const value = "legacy verified " + locale;
      if (locale === "zh-CN") {
        const candidate = popup.getByRole("checkbox").first();
        await candidate.waitFor();
        assert(await save.isDisabled());
        assert(!(await candidate.isChecked()));
        await candidate.check();
      } else {
        await popup.locator("summary").evaluate((summary) => {
          summary.parentElement.open = true;
        });
        await popup.locator('[name="key"]').fill("retention " + locale);
        await popup.locator('[name="value"]').fill(value);
      }
      const posted = page.waitForResponse(
        (response) => new URL(response.url()).pathname === legacy && response.request().method() === "POST",
      );
      await save.click();
      const receipt = await posted;
      assert(receipt.ok(), "Legacy convention save failed: " + receipt.status() + " " + (await receipt.text()));
      const expected = locale === "zh-CN" ? "four business days" : value;
      assert(
        (await receipt.json()).entries.some(({ value }) => value === expected),
        "Should return the successfully saved record",
      );
      await popup.getByText(expected, { exact: true }).waitFor();
      assert.equal(await popup.locator("a").count(), 0);
      await popup.locator("[data-close-memory]").click();
      await page.waitForFunction(
        ({ before }) => document.querySelector("[data-memory-manual-count]").textContent.includes(String(before + 1)),
        { before },
      );
      const current = await api(legacy);
      assert.equal(current.entries.length, before + 1);
      assert.equal(
        (await api(legacy, "POST", { entries: [current.entries.find(({ value }) => value === expected)] })).entries
          .length,
        before + 1,
      );
      assert.equal((await request(legacy, "POST", { entries: [{ key: "api key", value: "test" }] })).status(), 400);
      assert.equal((await api("/api/projects/" + other.id + "/memory")).entries.length, 0);
      await card.locator("[data-session-action='memory-legacy-details']").click();
      const text = popup.getByText(expected, { exact: true });
      await text.waitFor();
      await popup.locator("[data-close-memory]").click();
      assert.equal(await page.locator("#workspaceContextHeader .thread-heading").innerText(), title);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (locale === "zh-CN") {
        const p = "/api/projects/" + atlas.id;
        await api(p + "/memory-policy", "PATCH", {
          revision: 0,
          write: true,
          recall: true,
          model: { enabled: true, selection: { runtimeId: "codex", model: "gpt-fixture", effort: "medium" } },
        });
        await waitFor(async () => (await api(p + "/memory")).index.state === "ready");
        await page.reload();
        await page.locator("#prompt").waitFor();
        if (!(await card.isVisible())) await open.first().click();
        const choice = card.locator("[name=backfillDays]");
        await choice.waitFor();
        assert.equal(await choice.inputValue(), "");
        await choice.selectOption("7");
        assert.match(await card.locator("[data-memory-control-hint]").innerText(), /20/);
        await choice.selectOption("");
        const enabled = page.waitForResponse(
          (res) => new URL(res.url()).pathname === legacy && res.request().method() === "PATCH",
        );
        await enable.click();
        assert.equal((await enabled).status(), 200);
        assert.equal((await enabled).request().postDataJSON().backfillDays, undefined);
        await choice.waitFor({ state: "hidden" });
        assert.equal((await api(legacy)).automatic.enabled, true);
        assert.equal((await api(legacy)).automatic.contributed, 0);
        const sendNative = async (text) => {
          await page.locator("#prompt").fill(text);
          await page.locator("#sendButton").click();
          await waitFor(() =>
            app
              .calls()
              .some(
                ({ method, params }) =>
                  method === "turn/start" &&
                  params.threadId === "old-alpha" &&
                  JSON.stringify(params.input).includes(text),
              ),
          );
        };
        await sendNative("Our confirmed cache duration is twenty-four hours.");
        await waitFor(async () => (await api(legacy)).automatic.contributed === 1, 25000);
        const memoryEntry = (await api(p + "/memory")).entries.find(({ key }) => key === "cache-duration");
        assert(memoryEntry);
        const entrySource = memoryEntry.sources[0];
        const location = await api(
          p +
            "/memory-source?" +
            new URLSearchParams({
              conversation: entrySource.conversationId,
              message: entrySource.messageId,
              view: "location",
            }),
        );
        assert.equal(location.message.text, "Our confirmed cache duration is twenty-four hours.");
        assert.equal(location.nativeConversationId, "old-alpha");
        const sourcePage = await context.newPage();
        try {
          const path = "/task/" + encodeURIComponent("harness:" + entrySource.conversationId);
          const query = new URLSearchParams({ project: atlas.id, memoryMessage: entrySource.messageId });
          await sourcePage.goto(app.base + path + "?" + query);
          const openConversation = sourcePage.locator("[data-memory-source-open]:visible");
          await openConversation.waitFor();
          assert.equal(await openConversation.getAttribute("href"), "/task/old-alpha");
        } finally {
          await sourcePage.close();
        }
        await page.screenshot({ path: join(proof, "native-enabled-" + locale + "-" + width + ".png") });
        await enable.click();
        await waitFor(async () => (await api(legacy)).automatic.paused);
        await sendNative("This complete remark occurred in the paused interval.");
        await enable.click();
        await waitFor(async () => !(await api(legacy)).automatic.paused);

        const { conversation } = await api(harness, "POST", { runtimeId: "codex", projectId: atlas.id });
        const dest = harness + "/" + conversation.id;
        const { runId } = await api(dest + "/runs", "POST", {
          requestId: crypto.randomUUID(),
          text: "What is the check window?",
        });
        await waitFor(async () => (await api(dest)).run?.status === "complete");
        const { recalls } = await api(dest + "/memory");
        assert(
          recalls.find((receipt) => receipt.runId === runId && receipt.status === "sent")?.references[0]?.manual
            ?.length,
        );
        assert.equal((await api(dest + "/memory-summary")).recalled, 1);
        assert(
          app
            .calls()
            .some(
              (call) =>
                call.method === "turn/start" && JSON.stringify(call.params.input).includes("four business days"),
            ),
        );
        await page.goto(app.base + "/task/harness:" + conversation.id);
        await open.first().click();
        await card.locator("[data-memory-control-counts]:visible").waitFor();
        assert.equal(await card.locator("[data-memory-recalled]").innerText(), "1");
        assert(await card.locator("[data-memory-control-settings]").isVisible());
        const primaryBox = await card.locator("[data-memory-control-main]").boundingBox();
        const pauseBox = await card.locator("[data-memory-control-button]").boundingBox();
        assert(Math.abs(primaryBox.y - pauseBox.y) <= 1, "Desktop session actions should share one row");

        const completeVisibleRun = async (text) => {
          await page.locator("#prompt").fill(text + " Start the comparison turn.");
          const newRun = page.waitForResponse(
            (response) => new URL(response.url()).pathname === dest + "/runs" && response.request().method() === "POST",
          );
          await page.locator("#sendButton").click();
          const response = await newRun;
          assert.equal(response.status(), 201);
          const { runId } = await response.json();
          await waitFor(async () => {
            const snapshot = await api(dest);
            return snapshot.run?.id === runId && snapshot.canSteer;
          }).catch(async (error) => {
            const snapshot = await api(dest);
            throw new Error("Expected a visible steerable run; current status is " + snapshot.run?.status, {
              cause: error,
            });
          });
          await page.locator('#sessionExecutionSlot[data-state="running"]').waitFor();
          await api(dest + "/steer", "POST", {
            requestId: crypto.randomUUID(),
            expectedTurnId: runId,
            text,
          });
          await page.locator('#sessionExecutionSlot[data-state="completed"]').waitFor();
        };

        const summaryPath = dest + "/memory-summary";
        const originalCount = (await api(summaryPath)).contributed;
        const oldSummary = Promise.withResolvers();
        const releaseSummary = Promise.withResolvers();
        const isSummary = (url) => url.pathname === summaryPath;
        let summaryReads = 0;
        const holdSummary = async (route) => {
          if (++summaryReads !== 1) return route.continue();
          const response = await route.fetch();
          const previous = await response.json();
          oldSummary.resolve(previous.contributed);
          await releaseSummary.promise;
          await route.fulfill({ response, json: { ...previous, contributed: 9999 } }).catch(() => {});
        };
        await page.locator('#sessionInspector [data-session-action="close"]').click();
        await page.route(isSummary, holdSummary);
        try {
          await open.first().click();
          assert.equal(await oldSummary.promise, originalCount);
          await completeVisibleRun(
            "As a Taipei-based architecture consultant, dumplings and noodles are my favorites.",
          );
          const newCount = (await api(summaryPath)).contributed;
          assert.equal(summaryReads, 1, "run transitions must coalesce while the old summary is held");
          releaseSummary.resolve();
          await card
            .locator("[data-memory-contributed]")
            .filter({ hasText: new RegExp("^" + newCount + "$") })
            .waitFor();
          await waitFor(() => summaryReads >= 2).catch((error) => {
            throw new Error("One read must follow the stale response", { cause: error });
          });
          assert.equal(summaryReads, 2, "one fresh summary must follow the outdated response");
        } finally {
          releaseSummary.resolve();
          await page.unroute(isSummary, holdSummary);
        }

        const isPolicy = (url) => url.pathname === dest + "/memory-policy";
        const policyRequested = Promise.withResolvers();
        const releasePolicy = Promise.withResolvers();
        const blockedReview = "Memory preferences changed while this request was waiting.";
        let policyWrites = 0;
        let failureReads = 0;
        const failPolicy = async (route) => {
          if (route.request().method() !== "PATCH") return route.continue();
          ++policyWrites;
          policyRequested.resolve();
          await releasePolicy.promise;
          await route.fulfill({ status: 409, json: { error: blockedReview, code: "conflict" } });
        };
        const observeRead = (route) => {
          ++failureReads;
          return route.continue();
        };
        await page.route(isPolicy, failPolicy);
        await page.route(isSummary, observeRead);
        try {
          await card.locator("[data-memory-control-button]").click();
          await policyRequested.promise;
          await completeVisibleRun("Personalize the feedback check without altering saved memory preferences.");
          const rejected = page.waitForResponse(
            (response) => isPolicy(new URL(response.url())) && response.request().method() === "PATCH",
          );
          releasePolicy.resolve();
          assert.equal((await rejected).status(), 409);
          const status = card.locator("[data-memory-control-status]");
          await status.filter({ hasText: blockedReview }).waitFor();
          assert.equal(failureReads, 0, "automatic refresh must not replace the failed save");
          const retry = card.locator("[data-memory-control-main]:visible");
          await retry.click();
          await card.locator("[data-memory-control-counts]:visible").waitFor();
          assert.equal(failureReads, 1, "retry should only read the current preference");
          assert.equal(policyWrites, 1, "a rejected preference mutation must not be sent again");
        } finally {
          releasePolicy.resolve();
          await page.unroute(isSummary, observeRead);
          await page.unroute(isPolicy, failPolicy);
        }

        await card.screenshot({ path: join(proof, "managed-" + locale + "-" + width + ".png") });
        if (await card.locator("[data-session-action=memory-history]").isVisible())
          await card.locator("[data-session-action=memory-history]").click();
        else {
          await card.locator("[data-session-action=memory-details]").click();
          await popup.locator("[data-memory-backfill] summary").click();
        }
        await popup.locator("[data-memory-backfill][open]").waitFor();
        await popup.locator('[data-memory-backfill] select[name="days"]').waitFor();
        assert.equal(await popup.locator("[data-session-memory-project]").count(), 0);
        await popup.locator("[data-close-memory]").click();

        const settings = card.locator("[data-memory-control-settings]");
        const form = popup.locator("[data-session-memory-form]");
        const loadError = "Memory settings are temporarily unavailable.";
        const held = Promise.withResolvers();
        const release = Promise.withResolvers();
        let settingsReads = 0;
        const testSettingsLoad = async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          settingsReads++;
          if (settingsReads === 1) return route.fulfill({ status: 503, json: { error: loadError } });
          if (settingsReads === 2) return route.continue();
          held.resolve();
          await release.promise;
          await route.continue().catch(() => {});
        };
        await page.route(isPolicy, testSettingsLoad);
        try {
          await settings.click();
          await popup.locator("[data-session-memory-status]").filter({ hasText: loadError }).waitFor();
          await popup.locator("[data-memory-load-retry]").click();
          await form.waitFor();
          await popup.screenshot({ path: join(proof, "settings-" + locale + "-" + width + ".png") });
          await page.keyboard.press("Escape");
          await popup.waitFor({ state: "detached" });
          assert(await settings.evaluate((button) => document.activeElement === button));
          assert.equal(settingsReads, 2);

          await settings.click();
          await held.promise;
          const cancelled = page.waitForEvent("requestfailed", {
            predicate: (request) => isPolicy(new URL(request.url())) && request.method() === "GET",
          });
          await popup.locator("[data-close-memory]").click();
          await cancelled;
          await popup.waitFor({ state: "detached" });
          assert(await settings.evaluate((button) => document.activeElement === button));
          assert.equal(settingsReads, 3);
        } finally {
          release.resolve();
          await page.unroute(isPolicy, testSettingsLoad);
        }

        const detailRoute = (url) => url.pathname === dest + "/memory";
        const addSource = async (route) => {
          const response = await route.fetch();
          const payload = await response.json();
          payload.recalls.unshift({
            status: "sent",
            references: [{ id: memoryEntry.id, sources: [entrySource] }],
          });
          await route.fulfill({ response, json: payload });
        };
        await page.route(detailRoute, addSource);
        try {
          await card
            .locator("[data-session-action=memory-details]:visible, [data-session-action=memory-history]:visible")
            .first()
            .click();
          const href =
            "/task/" +
            encodeURIComponent("harness:" + entrySource.conversationId) +
            "?" +
            new URLSearchParams({ project: atlas.id, memoryMessage: entrySource.messageId });
          const source = popup.locator(`a[data-session-memory-source][href=${JSON.stringify(href)}]`).first();
          const expectedSource = new URL(href, app.base);
          const sourceTabPromise = context.waitForEvent("page");
          await source.click({ modifiers: ["Control"] });
          const sourceTab = await sourceTabPromise;
          try {
            await sourceTab.waitForURL(expectedSource.href);
            assert(await popup.isVisible());
          } finally {
            await sourceTab.close();
          }
          await source.focus();
          await source.press("Enter");
          await page.waitForURL(expectedSource.href);
          await popup.waitFor({ state: "detached" });
          const openConversation = page.locator("[data-memory-source-open]:visible");
          await openConversation.waitFor();
          assert.equal(await openConversation.getAttribute("href"), "/task/old-alpha");
        } finally {
          await page.unroute(detailRoute, addSource);
        }
      }
    } finally {
      await browser.close();
    }
  }
  console.log(
    "Session memory inspector, explicit legacy review, idempotency, project isolation and same-project recall passed.",
  );
} finally {
  await app.dispose();
}
