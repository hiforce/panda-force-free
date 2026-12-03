import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { root, launchOptions } from "../support/browser-runtime.mjs";

// A 20KB Python file contains identifiers that also occur in the UI dictionary.
// Explicit message bindings must never fight CodeMirror over its highlighted nodes.
const text =
  "class Error(Exception):\n    pass\n\nclass Files:\n    def Download(self):\n        return Error\n\n".repeat(225);
const directory = await mkdtemp(join(tmpdir(), "code-viewer-i18n-"));
let server, browser;
try {
  const entry = join(directory, "entry.js");
  await writeFile(
    entry,
    `
import {createFilePreview} from ${JSON.stringify(`${root}/src/client/file-preview/controller.ts`)};
import {createI18n} from ${JSON.stringify(`${root}/src/client/i18n/index.js`)};
const locale = new URL(location.href).searchParams.get('locale');
const i18n = createI18n({storage:{getItem:()=>locale},languages:[]});
await i18n.ready;
i18n.bindings.bind(document);
const preview = createFilePreview({t:i18n.t});
window.api = {preview,i18n};
window.ready = preview.open({path:'example.py'}).then(()=>new Promise(resolve=>setTimeout(resolve,500)));
`,
  );
  const build = await Bun.build({ entrypoints: [entry], target: "browser" });
  assert.ok(build.success, build.logs.join("\n"));
  const bundle = await build.outputs[0].text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (/^\/locales\/zh-(CN|HK|TW)\.json$/.test(path)) return new Response(Bun.file(`${root}/public${path}`));
      if (path === "/bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
      if (path === "/file-preview.css" || path === "/style.css" || path === "/workbench.css") {
        return new Response(Bun.file(`${root}/public${path}`));
      }
      if (path === "/api/files/download") return new Response(text);
      return new Response(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/workbench.css"><button id="ui" data-pf-message="common.settings">Settings</button><script type="module" src="/bundle.js"></script>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  for (const [engine, locale, width] of [
    [chromium, "en", 1440],
    [webkit, "zh-CN", 390],
  ]) {
    browser = await engine.launch(engine === chromium ? launchOptions() : { headless: true });
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 500 });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let timer;
    try {
      await Promise.race([
        (async () => {
          await page.goto(`http://127.0.0.1:${server.port}?locale=${locale}`, { waitUntil: "domcontentloaded" });
          await page.waitForFunction(() => Boolean(window.ready));
          await page.evaluate(() => window.ready);
          assert.equal(await page.locator("#ui").textContent(), locale === "zh-CN" ? "设置" : "Settings");
          assert.equal(await page.locator(".cm-content").getAttribute("contenteditable"), "false");
          assert.ok(await page.locator(".cm-line span[class]").count(), "20KB Python should be highlighted");
          assert.ok(
            await page
              .locator(".cm-line")
              .allTextContents()
              .then(
                (lines) =>
                  lines.some((line) => line.includes("class Error")) &&
                  lines.some((line) => line.includes("class Files")) &&
                  lines.some((line) => line.includes("Download")),
              ),
          );
          await page.evaluate(async () => {
            await Promise.all([window.api.i18n.setPreference("en"), window.api.i18n.setPreference("zh-CN")]);
            await window.api.i18n.setPreference("zh-HK");
            await window.api.i18n.setPreference("zh-TW");
          });
          assert.ok(
            await page
              .locator(".cm-line")
              .allTextContents()
              .then((lines) => lines.some((line) => line.includes("class Error(Exception)"))),
          );
          await page.evaluate(() =>
            window.api.preview.open({ path: "example.md", gitStatus: { repoPath: "example.md" } }),
          );
          const held = Promise.withResolvers();
          const entered = Promise.withResolvers();
          await page.route("**/api/git/diff?*", async (route) => {
            entered.resolve();
            await held.promise;
            await route.fulfill({ json: { diff: "+stale diff body" } }).catch(() => {});
          });
          try {
            await page.locator('[data-file-view="diff"]').click();
            await entered.promise;
            const cancelled = page.waitForEvent("requestfailed", {
              predicate: (request) => new URL(request.url()).pathname === "/api/git/diff",
              timeout: 2400,
            });
            await page.locator('[data-file-view="preview"]').click();
            await cancelled;
            await page.locator(".file-preview-markdown").waitFor();
            assert.equal(await page.locator(".file-preview-diff").count(), 0);
          } finally {
            held.resolve();
          }
          await page.evaluate(() => {
            window.api.preview.close();
            return window.api.preview.open({ path: "next.py" });
          });
          await page.locator(".cm-content").waitFor();
          assert.equal(await page.locator("#filePreviewTitle").textContent(), "next.py");
          if (process.env.PANDA_FILE_PREVIEW_PROOF) {
            await mkdir(process.env.PANDA_FILE_PREVIEW_PROOF, { recursive: true });
            await page.screenshot({ path: join(process.env.PANDA_FILE_PREVIEW_PROOF, `preview-${width}.png`) });
          }
          await page.locator("#closeFilePreview").click();
          assert.equal(await page.locator("#filePreview").evaluate((node) => node.open), false);

          await page.evaluate(() => {
            document.body.classList.add("files-workspace");
            document.querySelector("#ui").focus();
            return window.api.preview.open({ path: "workspace.py" });
          });
          assert.equal(await page.locator("#filePreview").evaluate((node) => node.matches(":modal")), false);
          await page.locator("#closeFilePreview").click();
          assert.equal(await page.locator("#ui").evaluate((node) => document.activeElement === node), true);
          const finishResponse = Promise.withResolvers();
          await page.route("**/api/files/download?*path=stalled.py*", async (route) => {
            await finishResponse.promise;
            await route.fulfill({ body: text }).catch(() => {});
          });
          try {
            await page.evaluate(async () => {
              const timeout = AbortSignal.timeout.bind(AbortSignal);
              AbortSignal.timeout = (milliseconds) => timeout(milliseconds === 30_000 ? 50 : milliseconds);
              try {
                await window.api.preview.open({ path: "stalled.py" });
              } finally {
                AbortSignal.timeout = timeout;
              }
            });
            assert.equal(
              await page.locator(".file-preview-status").textContent(),
              "預覽載入逾時。請重新開啟檔案再試一次。",
            );
            assert.equal(await page.locator("#filePreviewContent").getAttribute("aria-busy"), "false");
          } finally {
            finishResponse.resolve();
          }
          assert.deepEqual(errors, []);
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Editor froze in ${locale}`)), 8000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      await page.close();
      await browser.close();
      browser = undefined;
    }
  }
  console.log(
    JSON.stringify({
      pythonBytes: Buffer.byteLength(text),
      locales: ["en", "zh-CN", "zh-HK", "zh-TW"],
      highlightedSourcePreserved: true,
      cancelledDiffOnViewChange: true,
      immediateReopenPreservesNewContent: true,
      timedOutPreviewRecovers: true,
      desktopAndMobile: true,
    }),
  );
} finally {
  await browser?.close();
  server?.stop(true);
  await rm(directory, { recursive: true, force: true });
}
