import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const out = ".artifacts/harness-deliverables";
await mkdir(out, { recursive: true });
const media = mkdtempSync(join(tmpdir(), "panda-deliverable-media-"));
function sample(args, name) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args, join(media, name)]);
  assert.equal(result.status, 0, String(result.stderr));
}
sample(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.1", "-c:a", "pcm_s16le"], "voice.wav");
sample(["-f", "lavfi", "-i", "color=c=blue:s=64x64:r=5:d=0.2", "-c:v", "mpeg4"], "video.mp4");

const fixture = await createAppFixture({
  startupTimeoutMs: 60000,
  extraEnvironment: ({ dir }) => {
    const settingsFile = join(dir, "qwen-delivery-settings.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        deliverableFixture: media,
        modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
      }),
      { mode: 0o600 },
    );
    return {
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-delivery",
          name: "Qwen Code",
          command: new URL("../support/qwen-acp-fixture.mjs", import.meta.url).pathname,
          settingsFile,
        },
      ]),
    };
  },
});
const records = [];
try {
  for (const [engine, width, locale, prompt] of [
    [chromium, 1440, "en", "Generate a presentation with audio and video"],
    [webkit, 430, "zh-CN", "请制作幻灯片以及音频视频"],
    [webkit, 390, "zh-HK", "請製作幻燈片以及錄音影片"],
    [webkit, 320, "zh-TW", "請製作簡報及影音"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        isMobile: width < 768,
        hasTouch: width < 768,
        acceptDownloads: true,
      });
      await fixture.signIn(context);
      await context.addInitScript((locale) => {
        if (location.protocol.startsWith("http")) localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(60000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.url().includes("/api/files/slide-preview")) console.log("Slide response", response.status());
      });
      await page.goto(fixture.base + "/new");
      await page.locator("#harnessButton").click();
      await page.locator('[data-harness-select="qwen-delivery"]').click();
      await page.waitForFunction(() =>
        document.querySelector("#composerSettingModel")?.textContent?.includes("Qwen Local"),
      );
      await page.locator("#prompt").fill(prompt);
      await page.locator("#sendButton").click();
      const link = (name) => page.locator('#conversation a[data-file-reference$="' + name + '"]');
      await link("history.pptx").waitFor();
      await page.waitForFunction(
        () => globalThis.__pandaForceDebug.state.active?.turns?.at(-1)?.status === "completed",
      );
      for (const name of ["history.pptx", "voice.wav", "video.mp4"]) assert.equal(await link(name).count(), 1);
      await link("history.pptx").click();
      const dialog = page.locator("#filePreview[open]");
      await dialog.waitFor();
      const image = dialog.locator("[data-slide-image]");
      try {
        await image.waitFor({ state: "visible" });
      } catch (error) {
        console.error("Slide preview:", await dialog.innerHTML(), "Page errors:", errors, "Server:", fixture.logs());
        await page.screenshot({ path: out + "/failure-" + locale + ".png", scale: "css" });
        throw error;
      }
      await page.waitForFunction(() => document.querySelector("#filePreview [data-slide-image]")?.naturalWidth > 0);
      const first = await image.getAttribute("src");
      const slidePath = await link("history.pptx").getAttribute("data-file-reference");
      const previewUrl =
        fixture.base + "/api/files/slide-preview?" + new URLSearchParams({ path: slidePath, page: "1" });
      const denied = await browser.newContext();
      try {
        const result = await denied.request.get(previewUrl);
        assert.notEqual(result.status(), 200);
      } finally {
        await denied.close();
      }
      const bad = await context.request.get(fixture.base + "/api/files/slide-preview?path=/etc/passwd&page=1");
      assert.notEqual(bad.status(), 200);
      await dialog.locator("[data-slide-next]").click();
      await page.waitForFunction((first) => {
        const img = document.querySelector("#filePreview [data-slide-image]");
        return img?.src && img.src !== first && img.naturalWidth > 0;
      }, first);
      assert.equal(await dialog.locator("[data-slide-next]").isDisabled(), true);
      assert.equal(await dialog.locator("[data-slide-previous]").isDisabled(), false);
      await page.screenshot({ path: out + "/slides-" + locale + ".png", scale: "css" });
      async function download(name, source) {
        const response = await context.request.get(
          fixture.base + (await dialog.locator("#filePreviewDownload").getAttribute("href")),
        );
        assert.equal(response.status(), 200);
        assert.deepEqual(Buffer.from(await response.body()), readFileSync(source));
        const event = page.waitForEvent("download");
        await dialog.locator("#filePreviewDownload").click();
        assert.equal((await event).suggestedFilename(), name);
      }
      await download("history.pptx", slidePath);
      await dialog.locator("#closeFilePreview").click();
      for (const name of ["voice.wav", "video.mp4"]) {
        await link(name).click();
        await dialog.waitFor();
        await dialog.locator(".file-preview-status").waitFor();
        await download(name, join(media, name));
        await dialog.locator("#closeFilePreview").click();
      }
      // The same shared user message renderer must echo an uploaded, owned image
      // before refresh and after restoring the committed Harness conversation.
      const inputPng = readFileSync(new URL("../../public/assets/panda-icon.png", import.meta.url));
      await page
        .locator("#attachmentInput")
        .setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: inputPng });
      await page.waitForFunction(() => document.querySelector("#composerAttachments img")?.naturalWidth > 0);
      await page.locator("#prompt").fill("Describe this image");
      await page.locator("#sendButton").click();
      const sentImage = page.locator("#conversation .user-message-images img.message-image").last();
      await sentImage.waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll("#conversation .user-message-images img")].some((img) => img.naturalWidth > 0),
      );
      await page.waitForFunction(
        () =>
          globalThis.__pandaForceDebug.state.active?.turns?.at(-1)?.status === "completed" &&
          globalThis.__pandaForceDebug.state.active?.turns?.length >= 2 &&
          document.querySelector("#conversation .user-message-images img")?.getAttribute("alt") === "sample.png",
      );
      await sentImage.locator("..").click();
      await page.locator("#imageViewer[open]").waitFor();
      await page.waitForFunction(() => document.querySelector("#imageViewerImage")?.naturalWidth > 0);
      const inputLink = page.locator("#imageViewerDownload");
      const inputResponse = await context.request.get(fixture.base + (await inputLink.getAttribute("href")));
      assert.equal(inputResponse.status(), 200);
      assert.deepEqual(Buffer.from(await inputResponse.body()), inputPng);
      assert.match(inputResponse.headers()["content-disposition"], /attachment;.*sample\.png/);
      const originalInput = page.waitForEvent("download");
      await inputLink.click();
      assert.equal((await originalInput).suggestedFilename(), "sample.png");
      await page.locator("#closeImageViewer").click();
      await page.reload();
      for (const name of ["history.pptx", "voice.wav", "video.mp4"]) await link(name).waitFor();
      await sentImage.waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll("#conversation .user-message-images img")].some((img) => img.naturalWidth > 0),
      );
      assert.equal(await sentImage.getAttribute("alt"), "sample.png");
      await page.screenshot({ path: out + "/uploaded-image-" + locale + ".png", scale: "css" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
      records.push({
        locale,
        width,
        twoSlides: true,
        originalDownloads: true,
        historyReload: true,
        protectedPreview: true,
        uploadEcho: true,
      });
      console.log("Native Harness deliverables:", locale, width);
      await context.close();
    } finally {
      await browser.close();
    }
  }
  await writeFile(join(out, "result.json"), JSON.stringify({ passed: true, records }, null, 2));
} finally {
  await fixture.dispose();
  rmSync(media, { recursive: true, force: true });
}
