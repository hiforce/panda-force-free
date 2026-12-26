import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";

const proof = process.env.PANDA_MEMORY_ATLAS_PROOF || ".artifacts/project-memory-atlas";
await mkdir(proof, { recursive: true });
const app = await createAppFixture({
  applicationMemory: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 90000,
});
const browsers = [];
const call = async (context, path, method = "GET", data) => {
  const response = await context.request.fetch(app.base + path, { method, data, headers: { Origin: app.base } });
  assert(response.ok(), path + " " + response.status());
  return response.json();
};
try {
  browsers.push(await chromium.launch(), await webkit.launch());
  const seed = await browsers[0].newContext();
  await app.signIn(seed);
  const { revision } = await call(seed, "/api/projects");
  const { projects } = await call(seed, "/api/projects", "POST", {
    name: "Field Notes",
    code: "memory-atlas-fixture",
    revision,
    operationId: crypto.randomUUID(),
  });
  const project = projects.find(({ code }) => code === "memory-atlas-fixture");
  const id = project.id;
  await call(seed, "/api/projects/assign", "POST", {
    revision: (await call(seed, "/api/projects")).revision,
    projectId: id,
    sessionIds: ["old-alpha"],
  });
  const themes = [
    [
      "family",
      ["Sunday lunch", "Call with parents", "School celebration", "Old friends", "Birthday walk", "Family portrait"],
    ],
    ["food", ["Juniper kitchen", "Olive focaccia", "Breakfast at Harbor", "Soba broth", "Yuzu tea", "Noodle class"]],
    ["clothing", ["Linen coat", "Winter boots", "Running layers", "Blue scarf", "Travel jacket", "Studio apron"]],
    ["home", ["Garden sketch", "New address", "Kitchen light", "Front porch", "Studio move", "Bookshelf"]],
    ["travel", ["Willow Cove", "Stonebridge trail", "Alpine train", "Coastal path", "Ferry crossing", "Museum day"]],
    [
      "work",
      ["Atlas kickoff", "Architecture review", "Launch checklist", "Field research", "Design handoff", "Decision log"],
    ],
    ["hobby", ["Woodworking", "Film night", "Night photography", "Model boat", "Studio ceramics", "Garden club"]],
  ];
  const entries = Array.from({ length: 154 }, (_, index) => {
    const [theme, titles] = themes[index % themes.length];
    const title = titles[Math.floor(index / themes.length) % titles.length];
    return {
      key: `${theme}-${title.toLowerCase().replaceAll(" ", "-")}-${index + 1}`,
      value: `${title} — field note ${index + 1}.`,
      scope: "project",
    };
  });
  for (let i = 0; i < entries.length; i += 8)
    await call(seed, "/api/personal/harness/legacy-memory/old-alpha", "POST", { entries: entries.slice(i, i + 8) });
  const api = "/api/projects/" + id + "/memory-terrain";
  await call(seed, "/api/projects/" + id + "/memory-policy", "PATCH", {
    revision: 0,
    write: true,
    recall: true,
    model: { enabled: true, selection: { runtimeId: "codex", model: "gpt-fixture", effort: "medium" } },
  });
  const { conversation } = await call(seed, "/api/personal/harness/conversations", "POST", {
    runtimeId: "codex",
    projectId: id,
  });
  await call(seed, "/api/personal/harness/conversations/" + conversation.id + "/runs", "POST", {
    text: "I will visit Willow Cove with my daughter Mira.",
    requestId: crypto.randomUUID(),
  });
  const newConversation = async (memoryPrivate = false) =>
    (
      await call(seed, "/api/personal/harness/conversations", "POST", {
        runtimeId: "codex",
        projectId: id,
        memoryPrivate,
      })
    ).conversation;
  const restaurantText = "我在银河市云杉路的松针茶室喝了桂花茶。";
  const source = await newConversation();
  await call(seed, "/api/personal/harness/conversations/" + source.id + "/runs", "POST", {
    text: restaurantText,
    requestId: crypto.randomUUID(),
  });
  const dense = await waitFor(async () => {
    const model = await call(seed, api + "?view=atlas");
    return model.links.some(({ kind }) => kind === "participant") &&
      model.links.filter(({ kind }) => kind === "locatedIn").length === 2
      ? model
      : null;
  }, 30000);
  const total = dense.places.length;
  assert.equal(dense.plates.length, 1);
  assert(total > 154);
  const food = dense.places.filter(({ atlas }) => atlas.topics.includes("food")).length;
  const city = dense.places.find(({ entry }) => entry.entity === "place" && entry.title === "银河市");
  assert(city);
  const cityCount = dense.places.filter(({ atlas }) => atlas.locations?.includes(city.entry.id)).length;
  assert.equal(cityCount, 4);
  const privateReader = await newConversation(true);
  const readerPath = "/api/personal/harness/conversations/" + privateReader.id;
  await call(seed, readerPath + "/runs", "POST", {
    text: "云杉的哪家店？也可以上网补充。",
    requestId: crypto.randomUUID(),
  });
  const answered = await waitFor(async () => {
    const details = await call(seed, readerPath);
    return details.run?.status === "complete" ? details : null;
  }, 30000);
  assert(
    answered.messages.some(({ role, text }) => role === "assistant" && text.includes(restaurantText)),
    "A web-enabled question should receive the authorized restaurant memory.",
  );
  await seed.close();
  for (const [browser, width, locale] of [
    [browsers[0], 1440, "zh-CN"],
    [browsers[1], 320, "zh-TW"],
  ]) {
    const context = await browser.newContext({
      locale,
      viewport: { width, height: 950 },
      isMobile: width < 760,
      hasTouch: width < 760,
      reducedMotion: width < 760 ? "reduce" : "no-preference",
    });
    try {
      await app.signIn(context);
      await context.addInitScript((lang) => {
        localStorage.setItem("panda-force-theme", "aurora");
        localStorage.setItem("panda-force-locale", lang);
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      if (width === 1440) {
        let attempt = 0;
        await page.route("**/memory-terrain?*", async (route) => {
          if (attempt++ === 0) {
            await route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({ error: "unavailable" }),
            });
            return;
          }
          await route.continue();
        });
      }
      await page.goto(
        app.base +
          "/project?id=" +
          id +
          "&tab=memory&memoryView=terrain" +
          (width === 1440 ? "&mapLayout=network" : ""),
      );
      if (width === 1440) await page.locator('[data-place-action="retry"]').click();
      const scene = page.locator("[data-atlas-scene]");
      const markers = scene.locator("[data-atlas-node]");
      const status = scene.locator("[data-atlas-status]");
      const checkCount = async (expected, stage) => {
        try {
          await status.filter({ hasText: new RegExp(`^${expected}\\s`) }).waitFor();
        } catch (error) {
          throw Error(
            `Atlas ${stage} (${width}) expected ${expected}, saw ${(await status.count()) ? await status.textContent() : "no scene"}`,
            { cause: error },
          );
        }
      };
      await checkCount(total, "initial");
      assert.equal(await page.locator("[data-memory-layout]").inputValue(), "atlas");
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector("[data-atlas-scene]")).position === "relative",
      );
      assert.equal(await markers.count(), total);
      assert.equal(await page.locator('[data-place-action="page-next"]').count(), 0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await scene.evaluate(async (element) => {
        await Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})),
        );
      });
      await page.screenshot({ path: join(proof, `atlas-${width}.png`) });
      const zoom = scene.locator("[data-atlas-scale]");
      const first = await zoom.textContent();
      await scene.locator('[data-atlas-action="in"]').click();
      await waitFor(async () => (await zoom.textContent()) !== first);
      await scene.locator('[data-atlas-action="fit"]').click();
      await waitFor(async () => (await zoom.textContent()) === first);
      if (width === 1440) {
        const box = await scene.boundingBox();
        const world = scene.locator("[data-atlas-world]");
        const before = await world.evaluate((node) => node.style.transform);
        await page.mouse.move(box.x + 22, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 70, box.y + box.height / 2 + 38, { steps: 5 });
        await page.mouse.up();
        assert.notEqual(await world.evaluate((node) => node.style.transform), before);
      }
      await page.locator('[data-atlas-action="filters"]').click();
      await page.locator("[data-atlas-location]").selectOption(city.entry.id);
      await checkCount(cityCount, "filter by city");
      await page.locator("[data-atlas-group]").selectOption("location");
      await scene.locator(".memory-atlas-cluster").filter({ hasText: "银河市" }).waitFor();
      assert.equal(await markers.count(), cityCount);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.waitForFunction(() => {
        const graph = document.querySelector("[data-atlas-scene]").getBoundingClientRect();
        const cluster = document.querySelector(".memory-atlas-cluster").getBoundingClientRect();
        return Math.abs(cluster.x + cluster.width / 2 - (graph.x + graph.width / 2)) < 20;
      });
      await page.screenshot({ path: join(proof, `atlas-location-${width}.png`), fullPage: true });
      await page.locator("[data-atlas-location]").selectOption("");
      await page.locator("[data-atlas-topic]").selectOption("food");
      await status.filter({ hasText: String(food) }).waitFor();
      assert.equal(await markers.count(), food);
      await page.locator("[data-atlas-group]").selectOption("time");
      assert.equal(await scene.locator(".memory-atlas-cluster").count(), 1);
      await page.locator("[data-atlas-period]").selectOption("older");
      await scene.locator("[data-atlas-empty]:not([hidden])").waitFor();
      await scene.locator('[data-atlas-action="reset"]').click();
      await checkCount(total, "clear filters");
      await page.locator("[data-atlas-group]").selectOption("topic");
      const query = page.locator("#memory-atlas-query");
      await query.evaluate(async (input) => {
        input.value = "unmatched pending query";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector('[data-atlas-filters-panel] button[data-atlas-action="reset"]').click();
        await new Promise(requestAnimationFrame);
      });
      assert.equal(await query.inputValue(), "");
      await checkCount(total, "reset a pending query");
      await query.fill("visit Willow Cove");
      await checkCount(1, "search event");
      assert.equal(await markers.count(), 1);
      await query.press("Enter");
      const selected = scene.locator('[aria-pressed="true"][data-atlas-node]');
      await selected.waitFor();
      await page.locator("[data-memory-place-detail]").scrollIntoViewIfNeeded();
      await page.locator("[data-memory-place-detail] .memory-place-value").filter({ hasText: "Willow Cove" }).waitFor();
      await query.fill("");
      await checkCount(total, "clear search");
      await page.locator('[data-atlas-action="focus"]').click();
      await page.locator(".memory-relation-proof summary").first().waitFor();
      assert.equal(await page.locator('[data-atlas-action="focus"]').getAttribute("aria-pressed"), "true");
      await page.locator(".memory-relation-proof summary").first().click();
      await page.locator('[data-atlas-action="filters"]').click();
      await page.screenshot({ path: join(proof, `atlas-selected-${width}.png`) });
      await page.evaluate((lang) => globalThis.__pandaForceI18n.setPreference(lang), width === 1440 ? "en" : "zh-HK");
      await page.locator("#memory-atlas-query").waitFor();
      assert.equal(
        await page.locator("#memory-atlas-query").getAttribute("placeholder"),
        width === 1440 ? "Search this graph" : "搜尋圖譜",
      );
      assert.equal(city.entry.value, city.entry.title);
      await page.goto(app.base + "/project?id=" + id + "&tab=memory&mapLayout=focus&place=" + city.entry.id);
      const detail = page.locator("[data-memory-place-detail]");
      const cityTitle = detail.getByRole("heading", { name: city.entry.title, exact: true });
      await cityTitle.waitFor();
      const practice = page.locator('[data-place-action="practice"]');
      await practice.click();
      await detail.locator('[data-place-action="reveal"]').click();
      assert(await cityTitle.evaluate((element) => element === document.activeElement));
      const layout = page.locator("[data-memory-layout]");
      await layout.selectOption("atlas");
      await scene.waitFor();
      await layout.selectOption("focus");
      await practice.waitFor();
      assert.equal(await practice.getAttribute("aria-pressed"), "false", "atlas ends the non-atlas practice session");
    } finally {
      await context.close();
    }
  }
  console.log("PC and H5 atlas draws over 150 nodes on one canvas and verifies filters, zoom, selection and recovery.");
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  await app.dispose();
}
