import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, devices, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const app = await createAppFixture();
const output = ".artifacts/creative-asset-reader-recovery";
const image = Buffer.from(await Bun.file("public/assets/skill-cover-science-illustration-v1.webp").arrayBuffer());
const detail = "/api/creative-assets/item";
const availability = "/api/creative-assets/availability";
await mkdir(output, { recursive: true });

async function seed(context, project, title) {
  const params = new URLSearchParams({
    project,
    title,
    kind: "image",
    name: "original.webp",
    locale: "en",
    id: "c-" + crypto.randomUUID(),
    operationId: crypto.randomUUID(),
  });
  const response = await context.request.post(app.base + "/api/creative-assets/import?" + params, {
    data: image,
    headers: { Origin: app.base, "content-type": "application/octet-stream" },
  });
  assert.equal(response.status(), 201, await response.text());
  return (await response.json()).asset;
}

function projectLink(asset, version = asset.version) {
  return (
    "/project?" +
    new URLSearchParams({
      id: asset.project,
      kind: "image",
      asset: asset.id,
      assetVersion: version,
    })
  );
}

async function navigate(page, path) {
  await page.evaluate((path) => {
    history.pushState({ pandaForce: true }, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function readInline(page, title) {
  const inline = page.locator("[data-project-asset-reader]");
  await inline.locator("[data-project-asset-title]").getByText(title, { exact: true }).waitFor();
  await inline.locator("img[data-asset-native]").waitFor();
  return inline;
}

async function nextFrame(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function checkScopedFailure(context, project, locale) {
  const page = await context.newPage();
  try {
    const category = (kind) => "/project?" + new URLSearchParams({ id: project, kind });
    await page.route(
      (url) => url.pathname === "/creative-assets.bundle.js",
      (route) => route.abort("connectionreset"),
    );
    await page.goto(app.base + category("image"));
    await page.locator(".project-gallery-upload:enabled").click();
    const notice = page.locator("[data-creative-status][data-error=true]");
    await notice.waitFor();
    const unavailable = async (locale) =>
      (await Bun.file("src/shared/i18n/locales/" + locale + "/documents.json").json()).unavailable;
    await notice.getByText(await unavailable(locale), { exact: true }).waitFor();
    const nextLocale = locale === "en" ? "zh-CN" : "zh-TW";
    await page.evaluate((locale) => window.__pandaForceI18n.setPreference(locale), nextLocale);
    await notice.getByText(await unavailable(nextLocale), { exact: true }).waitFor();
    await navigate(page, category("slides"));
    await page.locator("[data-gallery-category=slides]").waitFor();
    await notice.waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
}

async function checkImportAcrossCategory(context, project) {
  const page = await context.newPage();
  const firstWrite = Promise.withResolvers(),
    release = Promise.withResolvers();
  const writes = [];
  const category = (kind) => "/project?" + new URLSearchParams({ id: project, kind });
  try {
    await page.route(
      (url) => url.pathname === "/api/creative-assets/import",
      async (route) => {
        writes.push(new URL(route.request().url()).searchParams);
        assert.equal(route.request().method(), "POST");
        assert.equal(route.request().headers()["content-type"], "application/octet-stream");
        if (writes.length === 1) {
          firstWrite.resolve();
          await release.promise;
        }
        const response = await context.request.post(route.request().url(), {
          data: image,
          headers: { Origin: app.base, "content-type": "application/octet-stream" },
        });
        assert.equal(response.status(), 201, await response.text());
        if (writes.length === 1) await route.abort("connectionreset");
        else await route.fulfill({ response });
      },
    );
    await page.goto(app.base + category("slides"));
    await page.locator(".project-gallery-upload:enabled").waitFor();
    await navigate(page, category("image"));
    await page.locator(".project-gallery-upload:enabled").click();
    const dialog = page.locator("dialog.creative-asset-dialog[open]");
    const filename = "recovered-import.webp";
    await dialog.locator("input[type=file]").setInputFiles({ name: filename, mimeType: "image/webp", buffer: image });
    const title = "Recovered import";
    await dialog.locator('[name="document-title"]').fill(title);
    const submit = dialog.locator('button[type="submit"]');
    await submit.click();
    await firstWrite.promise;
    await page.goBack();
    await page.locator("[data-gallery-category=slides]").waitFor();
    assert(await dialog.isVisible());
    assert.equal(await dialog.locator("input[type=file]").evaluate((input) => input.files?.[0]?.name), filename);
    assert.equal(await dialog.locator('[name="document-title"]').inputValue(), title);
    release.resolve();
    await dialog.locator('.document-form-error[role="alert"]').waitFor();
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(writes.length, 2);
    assert.equal(writes[1].get("operationId"), writes[0].get("operationId"));
    assert.equal(writes[1].get("id"), writes[0].get("id"));
    assert.equal(new URL(page.url()).searchParams.get("kind"), "slides");
    const catalog = await context.request.get(app.base + "/api/creative-assets?" + new URLSearchParams({ project }));
    assert(catalog.ok(), await catalog.text());
    assert.equal((await catalog.json()).assets.filter((asset) => asset.title === title).length, 1);
  } finally {
    release.resolve();
    await page.close();
  }
}

try {
  for (const [engine, options] of [
    [chromium, { viewport: { width: 1440, height: 900 }, locale: "en" }],
    [webkit, { ...devices["iPhone 13"], locale: "zh-HK" }],
  ]) {
    const browser = await engine.launch();
    const releaseRead = Promise.withResolvers();
    const releaseWrite = Promise.withResolvers();
    try {
      const context = await browser.newContext(options);
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (window === window.top) localStorage.setItem("panda-force-locale", locale);
      }, options.locale);
      const project = (suffix) => {
        const code = "asset-reader-" + engine.name() + "-" + suffix;
        return app.legacyProject({ code, name: code }).projects.find((item) => item.code === code).id;
      };
      const earlier = await seed(context, project("first"), "Previously opened original");
      const other = await seed(context, project("other"), "Other project original");
      const personal = await seed(context, "personal", "Original from activity");
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const inline = page.locator("[data-project-asset-reader]");
      const close = inline.locator("[data-project-asset-close]");
      const words = await Bun.file("src/shared/i18n/locales/" + options.locale + "/creative.json").json();

      await page.goto(app.base + projectLink(earlier, "older-version"));
      await inline.getByText(words.assetVersionChanged, { exact: true }).waitFor();
      assert.equal(await inline.locator("[data-asset-native], a[download]").count(), 0);

      const readStarted = Promise.withResolvers();
      const readReleased = Promise.withResolvers();
      let held = false;
      const detailRoute = (url) => url.pathname === detail && url.searchParams.get("id") === earlier.id;
      await page.route(detailRoute, async (route) => {
        if (held) return route.continue();
        held = true;
        readStarted.resolve();
        await releaseRead.promise;
        await route.fulfill({ status: 503, json: { messageId: "documents.unavailable" } }).catch(() => undefined);
        readReleased.resolve();
      });
      await navigate(page, projectLink(earlier));
      await readStarted.promise;
      await navigate(page, projectLink(other));
      await readInline(page, other.title);
      await navigate(page, projectLink(earlier));
      await readInline(page, earlier.title);
      await close.focus();
      releaseRead.resolve();
      await readReleased.promise;
      await nextFrame(page);
      assert.equal(new URL(page.url()).searchParams.get("assetVersion"), earlier.version);
      assert.equal(await inline.locator("[data-asset-view-retry]:visible").count(), 0);
      assert(await inline.locator("img[data-asset-native]").isVisible());
      assert(await close.evaluate((button) => button === document.activeElement));
      await page.unroute(detailRoute);
      await page.screenshot({ path: output + "/" + engine.name() + "-inline.png" });
      await close.click();
      const card = page.locator('[data-creative-asset="' + earlier.id + '"]');
      await card.waitFor();
      assert(await card.evaluate((button) => button === document.activeElement));
      assert.equal(new URL(page.url()).searchParams.get("kind"), "image");

      // The submitted write completes after reopening the exact original selection.
      const writeStarted = Promise.withResolvers();
      const wrote = Promise.withResolvers();
      let writes = 0;
      await page.route(
        (url) => url.pathname === availability,
        async (route) => {
          writes++;
          writeStarted.resolve();
          await releaseWrite.promise;
          try {
            const response = await route.fetch();
            assert.ok(response.ok(), await response.text());
            await route.fulfill({ response }).catch(() => undefined);
            wrote.resolve();
          } catch (error) {
            wrote.reject(error);
          }
        },
      );
      await card.click();
      await readInline(page, earlier.title);
      await inline.locator(".personal-asset-more summary").click();
      await inline.locator("[data-asset-trash]").click();
      await page.locator("dialog.creative-asset-dialog[open] button[type=submit]").click();
      await writeStarted.promise;
      await navigate(page, projectLink(other));
      await readInline(page, other.title);
      await navigate(page, projectLink(earlier));
      await readInline(page, earlier.title);
      await close.focus();
      releaseWrite.resolve();
      await wrote.promise;
      await nextFrame(page);
      assert.equal(new URL(page.url()).searchParams.get("asset"), earlier.id);
      assert(await close.evaluate((button) => button === document.activeElement));
      assert.equal(writes, 1);
      const trash = await context.request.get(
        app.base + "/api/creative-assets?" + new URLSearchParams({ project: earlier.project, state: "trashed" }),
      );
      assert(trash.ok(), await trash.text());
      assert.equal((await trash.json()).assets.filter((item) => item.id === earlier.id).length, 1);

      await page.goto(
        app.base +
          "/create?" +
          new URLSearchParams({
            asset: personal.id,
            assetVersion: personal.version,
          }),
      );
      const personalReader = page.locator("[data-personal-reader]");
      await personalReader.locator("img[data-asset-native]").waitFor();
      await personalReader.getByText(personal.title, { exact: true }).first().waitFor();
      await page.screenshot({ path: output + "/" + engine.name() + "-personal.png" });
      await checkImportAcrossCategory(context, other.project);
      await checkScopedFailure(context, other.project, options.locale);
      assert.deepEqual(errors, []);
      console.log(
        engine.name() + ": versioned originals, late writes, return focus and localized modal recovery verified",
      );
    } finally {
      releaseRead.resolve();
      releaseWrite.resolve();
      await browser.close();
    }
  }
} finally {
  await app.dispose();
}
