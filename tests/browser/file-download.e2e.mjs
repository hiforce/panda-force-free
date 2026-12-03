import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createBrowserFixture, launchOptions } from "../support/browser-runtime.mjs";
const fixtureRoot = mkdtempSync(join(tmpdir(), "panda-force-preview-"));
const fixture = join(fixtureRoot, "agent's result.txt");
const body = "previewed from the Codex conversation\n<script>window.__fileXss=1</script>\n";
writeFileSync(fixture, body);
writeFileSync(
  join(fixtureRoot, "source.ts"),
  Array.from({ length: 100 }, (_, index) => `const line${index + 1} = ${index + 1};`).join("\n"),
);
writeFileSync(
  join(fixtureRoot, "notes.md"),
  "# Preview title\n\n**Formatted text**\n\n<script>window.__fileXss=1</script>",
);
writeFileSync(join(fixtureRoot, "archive.bin"), Buffer.from([0, 1, 2, 255]));
writeFileSync(join(fixtureRoot, "large.txt"), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
// A valid single-page PDF for the browser's built-in viewer.
const objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R >>",
  "<< /Length 0 >>\nstream\n\nendstream",
];
let pdf = "%PDF-1.4\n";
const offsets = [0];
for (const [index, object] of objects.entries()) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
}
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 5\n0000000000 65535 f \n${offsets
  .slice(1)
  .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
  .join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync(join(fixtureRoot, "report.pdf"), pdf);
const runtime = await createBrowserFixture({ workspaceDirectory: fixtureRoot });
const base = runtime.base;
let browser;
try {
  const direct = await fetch(
    `${base}/api/files/download?path=${encodeURIComponent(fixture)}&cwd=${encodeURIComponent(fixtureRoot)}`,
    { headers: runtime.headers },
  );
  assert.ok(direct.ok);
  assert.equal(await direct.text(), body);
  assert.ok(direct.headers.get("content-disposition")?.includes("filename*=UTF-8''agent%27s%20result.txt"));
  assert.equal(direct.headers.get("cache-control"), "no-store");
  assert.equal(direct.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    (await fetch(`${base}/api/files/download?path=${encodeURIComponent("/etc/hosts")}`, { headers: runtime.headers }))
      .status,
    404,
  );
  browser = await runtime.launchBrowser({ ...launchOptions(), channel: "chromium" });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1000, height: 720 } });
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem("panda-force-locale", "en");
  });
  const errors = [],
    downloads = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("download", (download) => downloads.push(download));
  await page.route("**/api/git/status?**", (route) =>
    route.fulfill({
      json: {
        root: fixtureRoot,
        entries: [
          { path: "source.ts", status: " M" },
          { path: "notes.md", status: "??" },
        ],
      },
    }),
  );
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForFunction(() => globalThis.__pandaForceDebug);
  await page.evaluate(
    ({ fixture, fixtureRoot }) => {
      const api = globalThis.__pandaForceDebug;
      (api.mutations.set("active", { id: "preview-thread", cwd: fixtureRoot, source: "local" }),
        api.workbench.threadOpened(api.state.active.id));
      document.querySelector("#conversation").replaceChildren();
      api.notify("item/completed", {
        turnId: "preview-turn",
        item: {
          id: "preview-answer",
          type: "agentMessage",
          phase: "final_answer",
          text: `The result is ready. :codex-file-citation{path="${fixture}" purpose="output" artifact_kind="text"}\n\n[source](./source.ts:70-72) [notes](./notes.md) [binary](./archive.bin) [large](./large.txt) [missing](./missing.txt) [PDF](./report.pdf) [blocked](/etc/hosts)`,
        },
      });
      // The Files panel follows the active project until the relative citation check below.
    },
    { fixture, fixtureRoot },
  );
  const links = page.locator("[data-local-conversation-final-assistant] a[data-file-reference]");
  assert.equal(await links.count(), 8);
  const attributes = await links.first().evaluate((node) => ({
    href: node.getAttribute("href"),
    download: node.getAttribute("download"),
    path: node.dataset.fileReference,
  }));
  assert.deepEqual(attributes, { href: "#file-reference", download: null, path: fixture });
  const ready = () =>
    page.waitForFunction(
      () =>
        document.querySelector("#filePreview")?.open &&
        document.querySelector("#filePreviewContent")?.getAttribute("aria-busy") === "false",
    );
  const openFiles = async () => {
    if (!(await page.locator("#sessionInspector").isVisible())) await page.locator("#sessionInfoButton").click();
    await page.locator("#sessionToolsTab").click();
    await page.locator('#sessionToolsList [data-session-tool="files"]').click();
  };
  await openFiles();
  await page.waitForFunction(() => document.querySelectorAll(".files-tree-row").length > 0);
  assert.ok(await page.locator('.files-tree-row[data-path="source.ts"]').count());
  const gitBadge = page.locator('.files-tree-row[data-path="source.ts"] .files-tree-git');
  await gitBadge.waitFor();
  assert.equal(await gitBadge.getAttribute("title"), "Git status:  M");
  await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("zh-CN"));
  assert.equal(await gitBadge.getAttribute("title"), "Git 状态： M");
  await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("en"));
  assert.equal(await page.locator("#filesSearchClear").isVisible(), false);
  const gitTab = page.locator('[data-files-view="git"]');
  await gitTab.click();
  assert.equal(await gitTab.getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#filesSearch").isVisible(), false);
  await page.locator('.files-git-section-changes [data-path="source.ts"]').waitFor();
  await page.locator('.files-git-section-unversioned [data-path="notes.md"]').waitFor();
  const changes = page.locator(".files-git-section-changes .files-git-section-header");
  await changes.click();
  assert.equal(await changes.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator('.files-git-section-changes [data-path="source.ts"]').count(), 0);
  await changes.click();
  await page.locator('.files-git-section-changes [data-path="source.ts"]').waitFor();
  await page.locator('[data-files-view="files"]').click();
  assert.equal(await page.locator("#filesSearch").isVisible(), true);
  assert.equal(await page.locator('.files-tree-row[data-path="large.txt"] .files-tree-button').isDisabled(), true);
  const search = (url) => url.pathname === "/api/files/search";
  const found = page.waitForResponse(
    (response) => search(new URL(response.url())) && new URL(response.url()).searchParams.get("query") === "source.ts",
  );
  await page.fill("#filesSearch", "source.ts");
  assert.equal((await found).status(), 200);
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll(".files-tree-row");
    return rows.length === 1 && rows[0].dataset.path === "source.ts";
  });
  let releaseSearch;
  const waitingSearch = new Promise((resolve) => (releaseSearch = resolve));
  const late = (url) => search(url) && url.searchParams.get("query") === "late-failure";
  await page.route(late, async (route) => {
    await waitingSearch;
    await route.fulfill({ status: 503, json: { messageId: "errors.couldNotLoadFiles" } });
  });
  const requested = page.waitForRequest((request) => late(new URL(request.url())));
  await page.fill("#filesSearch", "late-failure");
  await requested;
  await page.click("#filesSearchClear");
  const expired = page.waitForResponse((response) => late(new URL(response.url())));
  releaseSearch();
  await (await expired).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  await page.locator('.files-tree-row[data-path="notes.md"]').waitFor();
  await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("zh-CN"));
  await page.fill("#filesSearch", "no-matching-filename");
  await page.locator("#filesPanelStatus").getByText("未找到文件", { exact: true }).waitFor();
  await page.evaluate(() => globalThis.__pandaForceI18n.setPreference("en"));
  await page.click("#filesSearchClear");
  await page.locator('.files-tree-row[data-path="source.ts"] .files-tree-button').click();
  await ready();
  assert.equal(await page.locator(".cm-content").getAttribute("contenteditable"), "false");
  assert.equal(await page.locator(".cm-content").getAttribute("aria-readonly"), "true");
  await page.click("#closeFilePreview");
  await page.click("#closeFilesDialog");
  await page.locator("#filesDialog").waitFor({ state: "hidden" });
  let releasePreviousGit;
  let releaseCurrentGit;
  const previousGit = new Promise((resolve) => (releasePreviousGit = resolve));
  const currentGit = new Promise((resolve) => (releaseCurrentGit = resolve));
  const pendingGit = [previousGit, currentGit];
  const gitStatus = (url) => url.pathname === "/api/git/status";
  await page.route(
    gitStatus,
    async (route) => {
      await pendingGit.shift();
      await route.fulfill({ json: { root: fixtureRoot, entries: [] } });
    },
    { times: 2 },
  );
  const oldGit = page.waitForRequest((request) => gitStatus(new URL(request.url())));
  await openFiles();
  const previous = await oldGit;
  await page.click("#closeFilesDialog");
  await page.locator("#filesDialog").waitFor({ state: "hidden" });
  const isRootListing = (request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/workspace/tree" && url.searchParams.get("path") === "";
  };
  const rootRequests = [];
  const countRootListing = (request) => {
    if (isRootListing(request)) rootRequests.push(request);
  };
  page.on("request", countRootListing);
  const reopened = page.waitForRequest((request) => gitStatus(new URL(request.url())));
  await openFiles();
  await reopened;
  const oldResponse = page.waitForResponse((response) => response.request() === previous);
  releasePreviousGit();
  await (await oldResponse).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(rootRequests.length, 0);
  const listing = page.waitForResponse((response) => isRootListing(response.request()));
  releaseCurrentGit();
  assert.equal((await listing).status(), 200);
  assert.equal(rootRequests.length, 1);
  page.off("request", countRootListing);
  await page.click("#closeFilesDialog");
  await page.evaluate(() => {
    globalThis.__pandaForceDebug.mutations.edit("active", (draft) => (draft.cwd = "/"));
  });
  const close = () => page.click("#closeFilePreview");
  await links.first().click();
  await ready();
  assert.equal(await page.locator("#filePreviewTitle").textContent(), "agent's result.txt");
  assert.equal(
    await page
      .locator(".cm-line")
      .allTextContents()
      .then((lines) => lines.slice(0, 2).join("\n") + "\n"),
    body,
  );
  assert.equal(await page.evaluate(() => window.__fileXss || 0), 0);
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(downloads.length, 0);
  // The dedicated download action still works, but opening a file never downloads it.
  const downloadPromise = page.waitForEvent("download");
  await page.click("#filePreviewDownload");
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "agent's result.txt");
  assert.equal(readFileSync(await download.path(), "utf8"), body);
  await page.keyboard.press("Escape");
  assert.equal(await links.first().evaluate((node) => document.activeElement === node), true);
  await links.nth(1).click();
  await ready();
  assert.equal(await page.locator(".cm-file-reference-line").count(), 3);
  await page.waitForFunction(() => document.querySelector(".file-preview-editor .cm-scroller").scrollTop >= 0);
  await close();
  await links.nth(2).click();
  await ready();
  assert.equal(await page.locator(".file-preview-markdown h1").textContent(), "Preview title");
  assert.equal(await page.locator(".file-preview-markdown strong").textContent(), "Formatted text");
  assert.equal(await page.locator(".file-preview-markdown script").count(), 0);
  assert.equal(await page.evaluate(() => window.__fileXss || 0), 0);
  await page.click('[data-file-view="source"]');
  assert.ok(
    await page
      .locator(".cm-line")
      .allTextContents()
      .then((lines) => lines.join("\n").includes("# Preview title")),
  );
  await close();
  for (const [index, message] of [
    [3, "Preview is not available for this file type."],
    [4, "This file is too large to preview."],
    [5, "File unavailable"],
    [7, "File unavailable"],
  ]) {
    await links.nth(index).click();
    await ready();
    assert.equal(await page.locator(".file-preview-status").textContent(), message);
    await close();
  }
  await links.nth(6).click();
  await ready();
  assert.ok((await page.locator(".file-preview-pdf").getAttribute("src")).startsWith("blob:"));
  await page.waitForTimeout(300);
  assert.equal(downloads.length, 1);
  await close();
  await page.evaluate(() => Object.defineProperty(navigator, "pdfViewerEnabled", { value: false, configurable: true }));
  await links.nth(6).click();
  await ready();
  assert.equal(
    await page.locator(".file-preview-status").textContent(),
    "PDF preview is not available in this browser.",
  );
  assert.equal(downloads.length, 1);
  await close();
  await page.evaluate(() => {
    delete navigator.pdfViewerEnabled;
  });
  // A closed or superseded request must not overwrite a new preview.
  let releaseResponse;
  const pending = new Promise((resolve) => {
    releaseResponse = resolve;
  });
  await page.route("**/api/files/download?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("path") === "./source.ts") {
      await pending;
      try {
        await route.fulfill({ body: "stale source" });
      } catch {}
    } else await route.continue();
  });
  await links.nth(1).click();
  await close();
  await links.first().click();
  await ready();
  releaseResponse();
  await page.waitForTimeout(50);
  assert.equal(await page.locator("#filePreviewTitle").textContent(), "agent's result.txt");
  assert.ok(
    await page
      .locator(".cm-line")
      .allTextContents()
      .then((lines) => lines.join("\n").includes("previewed from")),
  );
  await close();
  await page.setViewportSize({ width: 390, height: 844 });
  await links.first().click();
  await ready();
  const mobile = await page.locator("#filePreview").evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    return {
      left: bounds.left,
      right: bounds.right,
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  assert.ok(mobile.left >= 0 && mobile.right <= mobile.width && mobile.scrollWidth <= mobile.width);
  await page.screenshot({ path: "/tmp/panda-force-file-preview-mobile.png" });
  await close();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        preview: "ok",
        lineSelection: "ok",
        markdown: "ok",
        pdf: "ok",
        errorsAndLimits: "ok",
        staleRequests: "ok",
        explicitDownload: "ok",
        mobile,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await runtime.dispose();
  rmSync(fixtureRoot, { recursive: true, force: true });
}
