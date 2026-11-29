import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";
import sharp from "sharp";

const output = process.env.PANDA_RECALL_PROOF || ".artifacts/project-memory-natural-recall";
await mkdir(output, { recursive: true });
const question = "你目前对我有多少了解？";
const facts = [
  { key: "user-profile", value: "Lives in Sapporo.", scope: "user" },
  { key: "user-profession", value: "Builds radio telescopes.", scope: "user" },
  { key: "user-food-preferences", value: "Likes yuzu tea.", scope: "user" },
];
const familyValues = ["Older child restores model boats.", "Younger child draws cloud maps."];
const placeValue = "Enjoyed the coastal trail at Juniper Cove on a visit last Sunday.";
const app = await createAppFixture({
  applicationMemory: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 120000,
});
const sessions = "/api/personal/harness/conversations";
let project, otherProject, familyProject, graphEvent;
try {
  for (const [engine, width, locale] of [
    [chromium, 1440, "zh-CN"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        locale,
        isMobile: width < 760,
        hasTouch: width < 760,
      });
      await app.signIn(context);
      await context.addInitScript((lang) => {
        localStorage.setItem("panda-force-locale", lang);
        localStorage.setItem("panda-force-theme", "aurora");
      }, locale);
      const call = async (path, method = "GET", data) => {
        const response = await context.request.fetch(app.base + path, { method, data, headers: { Origin: app.base } });
        assert(response.ok(), path + " " + response.status() + " " + (await response.text()));
        return response.json();
      };
      const create = async (projectId, memoryPrivate = false) =>
        (
          await call(sessions, "POST", {
            projectId,
            runtimeId: "codex",
            memoryPrivate,
            ...(projectId ? {} : { cwd: join(app.dir, "alpha") }),
          })
        ).conversation;
      const run = async (id, text, attachmentIds) => {
        const path = sessions + "/" + id;
        const { runId } = await call(path + "/runs", "POST", { text, requestId: crypto.randomUUID(), attachmentIds });
        return waitFor(async () => {
          const details = await call(path);
          return (
            details.run?.id === runId &&
            details.run.status === "complete" &&
            details.messages.some(
              ({ role, status, runId: messageRun }) =>
                role === "assistant" && status === "complete" && messageRun === runId,
            ) &&
            details
          );
        }, 60000);
      };
      if (!project) {
        const addProject = async (name, code) => {
          const { revision } = await call("/api/projects");
          const catalog = await call("/api/projects", "POST", {
            name,
            code,
            revision,
            operationId: crypto.randomUUID(),
          });
          const created = catalog.projects.find((item) => item.code === code);
          await call("/api/projects/" + created.id + "/memory-policy", "PATCH", {
            revision: 0,
            write: true,
            recall: true,
            model: { enabled: true, selection: { runtimeId: "codex", model: "gpt-fixture", effort: "medium" } },
          });
          return created;
        };
        project = await addProject("Radio lab", "radio-lab");
        otherProject = await addProject("Other lab", "other-lab");
        familyProject = await addProject("Personal archive", "personal-archive");
        const { revision } = await call("/api/projects");
        await call("/api/projects/assign", "POST", { revision, projectId: project.id, sessionIds: ["old-alpha"] });
        await call("/api/personal/harness/legacy-memory/old-alpha", "POST", {
          entries: [...facts, { key: "build-timeout", value: "37 minutes", scope: "project" }],
        });
        const source = await create(project.id);
        await run(source.id, "Confirmed: my hobby is collecting meteorite maps.");
        await waitFor(async () => {
          const { entries } = await call("/api/projects/" + project.id + "/memory");
          return entries.some(({ key, scope }) => key === "user-hobby-meteorite-maps" && scope === "project");
        }, 60000);
        const personalSource = await create(familyProject.id);
        await run(personalSource.id, "My older child restores model boats. My younger child draws cloud maps.");
        await run(personalSource.id, "Last Sunday I visited Juniper Cove. I loved walking the coastal trail there.");
        await waitFor(async () => {
          const { entries } = await call("/api/projects/" + familyProject.id + "/memory");
          return [...familyValues, placeValue].every((value) =>
            entries.some(
              (entry) =>
                entry.value === value &&
                entry.sources.some(({ conversationId }) => conversationId === personalSource.id),
            ),
          );
        }, 60000);
        const event = await create(familyProject.id);
        const graphPath = "/api/projects/" + familyProject.id + "/memory";
        const plan = "I will visit Willow Cove with my daughter Mira.";
        const cancel = "I cancelled the Willow Cove visit.";
        const original = await run(event.id, plan);
        const savedPlan = await waitFor(
          async () =>
            (await call(graphPath)).entries.find(({ key, value }) => key === "willow-cove-visit" && value === plan),
          60000,
        );
        await run(event.id, cancel);
        const cancelled = await waitFor(
          async () => (await call(graphPath)).entries.find(({ id, value }) => id === savedPlan.id && value === cancel),
          60000,
        );
        const focus = await call(graphPath + "-terrain?view=focus&hops=1&place=" + cancelled.id);
        assert.equal(focus.places.find(({ entry }) => entry.id === cancelled.id).entry.event.status, "cancelled");
        assert(focus.links.some(({ kind, quote }) => kind === "participant" && quote === plan));
        assert(focus.links.some(({ kind, quote }) => kind === "destination" && quote === plan));
        const recordedAt = original.messages.find(({ role }) => role === "user").createdAt;
        const historical = await call(graphPath + "-terrain?view=focus&at=" + recordedAt + "&place=" + cancelled.id);
        assert.equal(historical.places.find(({ entry }) => entry.id === cancelled.id).entry.event.status, "planned");
        const backfillPath = sessions + "/" + event.id + "/memory-backfill";
        const request = {
          from: recordedAt - 1000,
          to: Date.now() + 1000,
          graphOnly: true,
          requestId: crypto.randomUUID(),
        };
        await call(backfillPath, "POST", request);
        await waitFor(async () => (await call(backfillPath)).task?.state === "complete", 60000);
        assert.equal((await call(backfillPath, "POST", request)).added, 0);
        await call(sessions + "/" + event.id, "DELETE");
        graphEvent = { id: cancelled.id, plan, cancel };
      }

      const page = await context.newPage();
      const styleErrors = [];
      page.on("response", (response) => {
        if (new URL(response.url()).pathname.endsWith(".css") && response.status() >= 400)
          styleErrors.push([response.url(), response.status()]);
      });
      page.on("requestfailed", (request) => {
        if (new URL(request.url()).pathname.endsWith(".css"))
          styleErrors.push([request.url(), request.failure()?.errorText]);
      });
      async function checkGraphStyles() {
        try {
          await page.waitForFunction(
            () => {
              const scene = document.querySelector(".memory-terrain-scene, .memory-atlas-scene");
              const marker = document.querySelector(".memory-terrain-marker, .memory-atlas-node");
              return (
                scene &&
                marker &&
                getComputedStyle(scene).position === "relative" &&
                getComputedStyle(marker).position === "absolute" &&
                getComputedStyle(document.body).backgroundColor !== "rgb(255, 255, 255)"
              );
            },
            undefined,
            { timeout: 8000 },
          );
        } catch (error) {
          const assets = await page.evaluate(() =>
            [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => [
              new URL(link.href).pathname,
              !!link.sheet,
              link.sheet?.cssRules.length,
            ]),
          );
          throw new Error(`Unstyled ${locale} graph: ${JSON.stringify({ assets, styleErrors })}`, { cause: error });
        }
      }
      page.setDefaultTimeout(60000);
      for (const memoryPrivate of [false, true]) {
        const target = await create(project.id, memoryPrivate);
        const result = await run(target.id, question);
        const answer = result.messages.find(({ role }) => role === "assistant").text;
        for (const { value } of facts) assert(answer.includes(value), answer);
        if (locale === "zh-CN") assert(answer.includes("Collects meteorite maps."));
        assert(!answer.includes("37 minutes"));
        if (memoryPrivate) {
          assert.equal(result.conversation.memoryPrivate, true);
        } else {
          const memory = await call(sessions + "/" + target.id + "/memory");
          assert.equal(memory.recalls[0].status, "sent");
          assert.equal(memory.recalls[0].references.length, locale === "zh-CN" ? 4 : 5);
        }
        await page.goto(app.base + "/task/harness:" + target.id);
        await page.getByText(answer, { exact: true }).waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const screenshot = locale + "-" + width + (memoryPrivate ? "-private" : "") + ".png";
        await page.screenshot({ path: join(output, screenshot) });

        if (memoryPrivate) {
          const [before, after, repository, values, followUp] =
            locale === "zh-CN"
              ? [
                  "My hobby is restoring wooden telescopes.",
                  "I draw star charts with fountain pens.",
                  "I created Orbit, an open-source tool: https://github.com/example/orbit.",
                  [
                    "Restores wooden telescopes.",
                    "Draws star charts with fountain pens.",
                    "Created Orbit, an open-source tool (https://github.com/example/orbit).",
                  ],
                  "还有没有补充？",
                ]
              : [
                  "My hobby is making paper globes.",
                  "I draw star charts with charcoal.",
                  "I maintain Meridian, an open-source tool: https://github.com/example/meridian.",
                  [
                    "Makes paper globes.",
                    "Draws star charts with charcoal.",
                    "Maintains Meridian, an open-source tool (https://github.com/example/meridian).",
                  ],
                  "還有沒有補充？",
                ];
          const source = await create(project.id);
          const url = "https://example.test/fixture";
          await run(source.id, before + " " + url + " " + after + " " + repository);
          await waitFor(async () => {
            const { entries } = await call("/api/projects/" + project.id + "/memory");
            return values.every((value) =>
              entries.some(
                (entry) =>
                  entry.value === value && entry.sources.some(({ conversationId }) => conversationId === source.id),
              ),
            );
          }, 60000);
          const result = await run(target.id, followUp);
          const reply = result.messages.findLast(({ role }) => role === "assistant").text;
          for (const value of values) assert(reply.includes(value), reply);
          assert(!reply.includes(url));
          assert(!reply.includes("37 minutes"));
          await page.getByText(reply, { exact: true }).waitFor();
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.screenshot({ path: join(output, locale + "-" + width + "-updated-recall.png") });
        }
      }

      const disabled = await create(project.id);
      await call(sessions + "/" + disabled.id + "/memory-policy", "PATCH", { revision: 0, recall: false });
      const projectPolicy = "/api/projects/" + project.id + "/memory-policy";
      const { revision, write, model } = await call(projectPolicy);
      const updated = await call(projectPolicy, "PATCH", { revision, write, model, recall: false });
      const blockedTargets = [await create(otherProject.id, true), await create(undefined, true)];
      for (const blocked of [...blockedTargets, await create(project.id, true)]) {
        const response = await run(blocked.id, question);
        assert.equal(
          response.messages.find(({ role }) => role === "assistant").text,
          "No project memories were provided.",
        );
      }
      await call(projectPolicy, "PATCH", { revision: updated.revision, write, model, recall: true });
      const disabledResult = await run(disabled.id, question);
      assert.equal(
        disabledResult.messages.find(({ role }) => role === "assistant").text,
        "No project memories were provided.",
      );

      const personal = await create(familyProject.id, true);
      const familyQuestion = locale === "zh-CN" ? "我的小孩情况？" : "我小孩的情況是什麼？";
      const placeQuestion = locale === "zh-CN" ? "我喜欢去哪些地方？" : "我喜歡去哪些地方？";
      await page.goto(app.base + "/task/harness:" + personal.id);
      await page.locator("#prompt").fill(familyQuestion);
      await page.locator("#sendButton").click();
      await page.getByText(familyValues.join(" "), { exact: true }).waitFor({ timeout: 30000 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, locale + "-" + width + "-family-recall.png") });
      const places = await run(personal.id, placeQuestion);
      assert.equal(places.messages.findLast(({ role }) => role === "assistant").text, placeValue);
      const outside = await create(otherProject.id, true);
      for (const query of [familyQuestion, placeQuestion]) {
        const answer = await run(outside.id, query);
        assert.equal(
          answer.messages.findLast(({ role }) => role === "assistant").text,
          "No project memories were provided.",
        );
      }

      const typedQuery = "What outing did I plan with my daughter Mira?";
      const typedRecall = await run((await create(familyProject.id, true)).id, typedQuery);
      assert(typedRecall.messages.findLast(({ role }) => role === "assistant").text.includes(graphEvent.cancel));
      const typedIsolation = await run((await create(otherProject.id, true)).id, typedQuery);
      assert.equal(
        typedIsolation.messages.findLast(({ role }) => role === "assistant").text,
        "No project memories were provided.",
      );
      await page.goto(
        app.base + "/project?" + new URLSearchParams({ id: familyProject.id, tab: "memory", memoryView: "records" }),
      );
      const typedSearch = page.locator("[data-memory-search]");
      await typedSearch.locator("input").fill("my daughter Mira");
      await typedSearch.locator('button[type="submit"]').click();
      await page.locator(`[data-memory-map-entry="${graphEvent.id}"]`).click();
      const typedDetail = page.locator("[data-memory-place-detail]");
      await typedDetail.locator(".memory-place-event").getByText("已取消").waitFor();
      await typedDetail.locator(".memory-relation-proof summary").first().click();
      await typedDetail.locator(".memory-relation-proof[open] blockquote").getByText(graphEvent.plan).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await checkGraphStyles();
      await page.screenshot({ path: join(output, locale + "-" + width + "-typed-graph.png") });

      const name = locale === "zh-CN" ? "青石湾" : "銀礫灣";
      const visit = `上週去了${name}，沿海散步很放鬆。`;
      const query = locale === "zh-CN" ? `你还记得${name}吗？` : `你還記得${name}嗎？`;
      const paths = "/api/projects/" + familyProject.id + "/memory";
      const eventSource = await create(familyProject.id);
      await run(eventSource.id, visit);
      const saved = await waitFor(
        async () =>
          (await call(paths + "?q=" + encodeURIComponent(name))).entries.find(
            (entry) => entry.episode && entry.value === visit,
          ),
        60000,
      );
      const reference = saved.sources.find(({ conversationId }) => conversationId === eventSource.id);
      assert(reference);
      assert(!(await call(paths)).entries.some((entry) => entry.value === visit));
      await call(sessions + "/" + eventSource.id, "DELETE");
      const timeline = await call(paths + "-terrain?view=timeline&place=" + saved.id);
      assert(timeline.places.some(({ entry }) => entry.id === saved.id && entry.episode && entry.title === visit));
      await page.goto(
        app.base +
          "/project?" +
          new URLSearchParams({
            id: familyProject.id,
            tab: "memory",
            memoryView: "records",
          }),
      );
      const searchForm = page.locator("[data-memory-search]");
      await searchForm.locator("input").fill(name);
      await searchForm.locator('button[type="submit"]').click();
      await page.locator(`[data-memory-map-entry="${saved.id}"]`).click();
      const marker = page.locator(`[data-memory-place="${saved.id}"][aria-pressed="true"]`);
      await marker.waitFor();
      await page.locator("[data-memory-place-detail] .memory-place-value").filter({ hasText: visit }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await checkGraphStyles();
      await page.screenshot({ path: join(output, locale + "-" + width + "-retained-graph.png") });
      const afterDelete = await run((await create(familyProject.id, true)).id, query);
      assert.equal(afterDelete.messages.findLast(({ role }) => role === "assistant").text, visit);
      const sourceHref =
        "/task/harness:" +
        eventSource.id +
        "?" +
        new URLSearchParams({
          project: familyProject.id,
          memoryMessage: reference.messageId,
        });
      await page.goto(app.base + sourceHref);
      await page.locator(".memory-source-body").filter({ hasText: visit }).waitFor();
      assert(await page.locator("[data-memory-source-open]").isHidden());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, locale + "-" + width + "-retained-memory.png") });
      for (const language of ["en", "zh-CN", "zh-HK", "zh-TW", locale]) {
        const dictionary = JSON.parse(
          await readFile(
            new URL("../../src/shared/i18n/locales/" + language + "/projects.json", import.meta.url),
            "utf8",
          ),
        );
        await page.evaluate((value) => globalThis.__pandaForceI18n.setPreference(value), language);
        assert.equal(
          await page.locator("[data-memory-source-reader-status]").textContent(),
          dictionary.memorySourceRetained,
        );
        assert.equal(await page.locator(".memory-source-body").textContent(), visit);
      }
      await page.locator("[data-memory-source-withdraw]").click();
      const dialog = page.getByRole("alertdialog");
      await dialog.locator("button").last().click();
      await page.locator(".memory-source-body").filter({ hasText: visit }).waitFor({ state: "hidden" });
      const afterWithdrawal = await run((await create(familyProject.id, true)).id, query);
      assert.equal(
        afterWithdrawal.messages.findLast(({ role }) => role === "assistant").text,
        "No project memories were provided.",
      );

      const landmark = locale === "zh-CN" ? "青杉港" : "白砂碼頭";
      const caption = `請記住這張照片，${landmark}晨跑活動的紀念照片。`;
      const original = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#255139" } })
        .png()
        .toBuffer();
      const upload = await context.request.post(app.base + "/api/chat-materials?name=run-" + locale + ".png", {
        headers: { Origin: app.base, "Content-Type": "application/octet-stream" },
        data: original,
      });
      assert(upload.ok(), "Chat material upload failed " + upload.status());
      const { attachment } = await upload.json();
      const visualSource = await create(familyProject.id);
      await run(visualSource.id, caption, ["material:" + attachment.materialId]);
      const visual = await waitFor(
        async () =>
          (await call(paths)).entries.find(
            (entry) => entry.key.startsWith("visual-memory-") && entry.value === caption,
          ),
        60000,
      );
      await call(sessions + "/" + visualSource.id, "DELETE");
      const visualQuestion = `你還記得${landmark}的照片嗎？`;
      const visualAnswer = await run((await create(familyProject.id, true)).id, visualQuestion);
      assert.equal(
        visualAnswer.messages.findLast(({ role }) => role === "assistant").text,
        "Compressed image recalled.",
      );
      const visualParams = new URLSearchParams({
        project: familyProject.id,
        memoryMessage: visual.sources[0].messageId,
      });
      await page.goto(app.base + "/task/harness:" + visualSource.id + "?" + visualParams);
      const thumbnail = page.locator("[data-memory-source-previews] img");
      await thumbnail.waitFor();
      const size = await thumbnail.evaluate((image) =>
        image.decode().then(() => [image.naturalWidth, image.naturalHeight]),
      );
      assert.deepEqual(size, [256, 192]);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, locale + "-" + width + "-retained-thumbnail.png") });
    } finally {
      await browser.close();
    }
  }
  console.log(
    "PC and H5 project recall verified family, relevant places, retained history and explicit withdrawal, and compressed image memory.",
  );
} finally {
  await app.dispose();
}
