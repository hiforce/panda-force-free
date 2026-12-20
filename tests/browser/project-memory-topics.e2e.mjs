import { chromium } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";
import { memoryTopicPage } from "../../src/server/project-memory/topics.ts";
import assert from "node:assert/strict";
const app = await createAppFixture({ startupTimeoutMs: 60000 });
const b = await chromium.launch();
try {
  for (const width of [390, 1440, 320, 430]) {
    const context = await b.newContext({
      viewport: { width, height: 844 },
      isMobile: width < 768,
      hasTouch: width < 768,
      deviceScaleFactor: width > 900 ? 0.6 : 1,
    });
    await app.signIn(context);
    await context.addInitScript(() => window === window.top && localStorage.setItem("panda-force-locale", "zh-CN"));
    const catalog = await (await context.request.get(app.base + "/api/projects")).json();
    const code = "test-" + width;
    const result = await (
      await context.request.post(app.base + "/api/projects", {
        headers: { Origin: app.base },
        data: { name: "运维实验室", code, revision: catalog.revision, operationId: crypto.randomUUID() },
      })
    ).json();
    const id = result.projects.find((x) => x.code === code).id;
    const p = await context.newPage();
    p.setDefaultTimeout(7500);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const requests = [];
    p.on("request", (r) => {
      if (r.url().includes("/memory")) requests.push(r.url().split(id).pop());
    });
    const route = app.base + "/project?id=" + id + "&tab=memory";
    await p.goto(route);
    await p.locator(".memory-topic-trail").first().waitFor();
    assert(requests.some((r) => r.includes("view=topics")));
    assert(!requests.some((r) => r.includes("memory-terrain") || r.includes("memory?offset")));
    const center = p.locator(".memory-cleanup>summary");
    await center.click();
    await p.locator("[data-schedule]").waitFor();
    assert(await p.locator("[data-schedule]").isDisabled());
    await center.click();
    const rows = Array.from({ length: 682 }, (_, i) => ({
      id: String(i),
      key: "test-" + i,
      state: "active",
      sources: [],
      value: "工作负载记录 " + i,
      title: "集群配置 " + i,
      recordedAt: Date.now() - i * 60000,
      annotations: {
        path: [
          [
            "机房部署",
            "网关",
            "数据库",
            "备份策略",
            "监控告警",
            "存储",
            "网络配置",
            "域名服务",
            "应用发布",
            "团队规范",
          ][i % 10],
        ],
        keywords: [],
        aliases: [],
      },
    }));
    await p.route("**/api/projects/*/memory?*", (r) => {
      const x = new URL(r.request().url()).searchParams;
      return x.get("view") === "topics"
        ? r.fulfill({ json: memoryTopicPage(rows, x.get("topic"), x.get("q"), Number(x.get("offset"))) })
        : r.continue();
    });
    await p.goto(route);
    await p.locator(".memory-topic-card").first().waitFor();
    if (process.env.PANDA_FORCE_MEMORY_PROOF)
      await p.screenshot({ path: process.env.PANDA_FORCE_MEMORY_PROOF + "/real" + width + ".png" });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const items = [
      { kind: "replace", before: rows.slice(0, 2), reason: "节点扩容已确认", value: "现有 11 个节点" },
      { kind: "conflict", before: rows.slice(2, 4), reason: "两条状态不同", value: "" },
    ];
    let state = { revision: 1, enabled: false, available: true, history: [], pending: { id: "review", items } };
    await p.route("**/memory-cleanup", (r) => {
      const action = r.request().postDataJSON()?.action;
      if (action === "apply") {
        assert.deepEqual(r.request().postDataJSON().choices, [true, "2"]);
        state = { revision: 2, enabled: false, available: true, history: [{ id: "review", at: Date.now(), items }] };
      }
      if (action === "undo") state.history[0].undone = true;
      return r.fulfill({ json: state });
    });
    await center.click();
    await p.locator("[data-choice='0']").check();
    await p.locator("[data-choice='1']").first().check();
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.PANDA_FORCE_MEMORY_PROOF)
      await p.screenshot({ path: process.env.PANDA_FORCE_MEMORY_PROOF + "/cleanup" + width + ".png" });
    await p.locator("[data-clean=apply]").click();
    await p.locator(".memory-cleanup section > details > summary").click();
    await p.locator("[data-clean=undo]").click();
    await p.locator("[data-clean=undo]").waitFor({ state: "detached" });
    await p.getByText("已撤销", { exact: false }).first().waitFor();
    await center.click();
    await p.locator(".memory-topic-card").first().click();
    await p.locator("[data-page='16']").click();
    await p.locator("[data-page='0']").waitFor();
    const input = p.locator(".memory-topic-search input");
    assert((await input.boundingBox()).width > 130);
    await input.fill("不存在");
    await input.press("Enter");
    await p.locator("[data-page]").first().waitFor({ state: "detached" });
    await input.fill("");
    await p.locator("[data-topic-body] article").first().waitFor();
    await p.locator("[data-memory-mode=records]").click();
    await p.locator("[data-memory-mode=terrain]").click();
    await p.locator(".memory-terrain-state").waitFor();
    assert.deepEqual(errors, []);
    console.log("passed", width);
    await context.close();
  }
} finally {
  await b.close();
  await app.dispose();
}
