import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const app = await createAppFixture({
  applicationMemory: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 60000,
});

async function holdRead(page, match, respond) {
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  const completed = Promise.withResolvers();
  await page.route(
    match,
    async (route) => {
      requested.resolve();
      await release.promise;
      try {
        await route.fulfill(respond);
      } catch (error) {
        if (!route.request().failure()) throw error;
      } finally {
        completed.resolve();
      }
    },
    { times: 1 },
  );
  return { requested: requested.promise, completed: completed.promise, deliver: () => release.resolve() };
}

async function seedTerrain(api) {
  const code = "terrain-recovery";
  const { projects, revision } = await api("/api/projects", "POST", {
    revision: (await api("/api/projects")).revision,
    name: "Terrain recovery",
    code,
    operationId: crypto.randomUUID(),
  });
  const { id } = projects.find((project) => project.code === code);
  const assignment = await api("/api/projects/assign", "POST", {
    projectId: id,
    sessionIds: ["old-alpha"],
    revision,
  });
  assert(assignment);
  await api("/api/personal/harness/legacy-memory/old-alpha", "POST", {
    entries: Array.from({ length: 8 }, (_, index) => ({
      key: "other-convention-" + index,
      value: "Map recovery fixture note " + index,
    })),
  });
  const endpoint = "/api/projects/" + id + "/memory-terrain";
  const overview = await waitFor(async () => {
    const result = await api(endpoint + "?view=overview");
    return result.plates.length > 1 ? result : null;
  });
  const [first, second] = overview.plates;
  const nextQuery = new URLSearchParams({ view: "overview", plate: second });
  if (overview.topic) nextQuery.set("topic", overview.topic);
  const nextPage = await api(endpoint + "?" + nextQuery);
  return { id, endpoint, overview, first, second, nextPage };
}

let terrain;
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    const active = [];
    try {
      const mobile = engine === webkit;
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        locale,
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: "reduce",
      });
      await app.signIn(context);
      await context.addInitScript((lang) => localStorage.setItem("panda-force-locale", lang), locale);
      const api = async (path, method = "GET", data) => {
        const response = await context.request.fetch(app.base + path, { method, data, headers: { Origin: app.base } });
        assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
        return response.json();
      };
      terrain ??= await seedTerrain(api);
      const { id, endpoint, overview, first, second, nextPage } = terrain;
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      const base = app.base + "/project?" + new URLSearchParams({ id, tab: "memory" });
      const layout = page.locator("[data-memory-layout]");
      const detail = page.locator("[data-memory-place-detail]");
      const scene = page.locator(".memory-terrain-scene");
      const settings = page.locator('a[href^="/settings/memory-settings"]');
      const next = page.locator('[data-place-action="page-next"]');
      const previous = page.locator('[data-place-action="page-prev"]');
      const retry = page.locator('[data-place-action="retry"]');
      const inPage = (plate) => (url) =>
        url.pathname === endpoint &&
        url.searchParams.get("view") === "overview" &&
        url.searchParams.get("plate") === plate;
      const waitForPlate = (plate) => page.waitForURL((url) => url.searchParams.get("plate") === plate);
      const focusIsOn = (item) => item.evaluate((element) => element === document.activeElement);
      const hold = async (match, respond) => {
        const read = await holdRead(page, match, respond);
        active.push(read);
        return read;
      };

      await page.goto(base + "&mapLayout=classic");
      await scene.waitFor();
      const slow = await hold(inPage(second), { json: nextPage });
      await next.press("Enter");
      await slow.requested;
      await settings.focus();
      assert(await focusIsOn(settings));
      slow.deliver();
      await slow.completed;
      await waitForPlate(second);
      await scene.waitFor();
      assert(await focusIsOn(settings), "a delayed successful page must preserve focus moved to settings");

      await page.route(
        inPage(first),
        (route) => route.fulfill({ status: 503, json: { error: "fixture-unavailable" } }),
        { times: 1 },
      );
      await previous.press("Enter");
      await retry.waitFor();
      assert(await focusIsOn(retry), "an in-map keyboard retry must receive focus when the page fails");
      await retry.press("Enter");
      await waitForPlate(first);
      await scene.waitFor();

      const stale = await hold(inPage(second), { json: nextPage });
      await next.press("Enter");
      await stale.requested;
      const cancelled = page.waitForEvent("requestfailed", {
        predicate: (request) => inPage(second)(new URL(request.url())),
      });
      await layout.selectOption("timeline");
      await cancelled;
      await page.locator('[data-memory-arrangement="timeline"] canvas').waitFor();
      const timelineAddress = page.url();
      stale.deliver();
      await stale.completed;
      assert.equal(page.url(), timelineAddress, "a superseded page may not write the browse address");
      assert.equal(new URL(timelineAddress).searchParams.get("mapLayout"), "timeline");

      const classic = (url) => url.pathname === endpoint && url.searchParams.get("view") === "overview";
      const lateFailure = await hold(classic, { status: 503, json: { error: "fixture-unavailable" } });
      await layout.selectOption("classic");
      await lateFailure.requested;
      const cancelledOnLeave = page.waitForEvent("requestfailed", {
        predicate: (request) => classic(new URL(request.url())),
      });
      await page.locator('[data-memory-mode="records"]').click();
      await cancelledOnLeave;
      lateFailure.deliver();
      await lateFailure.completed;
      await page.locator("[data-memory-records]").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("memoryView"), "records");
      assert.equal(await retry.count(), 0, "a failed response from the hidden map must not render a retry");

      const [start, replacement] = overview.places.map(({ entry }) => entry);
      const fallback = await api(endpoint + "?view=focus&hops=1&place=" + replacement.id);
      assert.equal(fallback.place, replacement.id);
      await page.goto(base + "&mapLayout=focus&place=" + start.id);
      const practice = page.locator('[data-place-action="practice"]');
      const reveal = detail.locator('[data-place-action="reveal"]');
      await practice.click();
      await reveal.click();
      assert(await focusIsOn(detail.locator(".memory-place-value code")));
      await page.route(
        (url) => url.pathname === endpoint && url.searchParams.get("hops") === "1",
        (route) => route.fulfill({ json: fallback }),
        { times: 1 },
      );
      await page.locator('[data-memory-hops="1"]').click();
      await page.waitForURL((url) => url.searchParams.get("place") === replacement.id);
      await reveal.waitFor();
      assert.equal(await detail.locator(".memory-place-value").count(), 0, "a fallback place needs its own reveal");
      console.log(locale + " verified terrain page focus, retries, stale responses and practice isolation");
    } finally {
      for (const read of active) read.deliver();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
