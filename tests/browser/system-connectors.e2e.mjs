import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { mkdir } from "node:fs/promises";
import { createHash, generateKeyPairSync } from "node:crypto";
import { Server, utils } from "ssh2";
import { createAppFixture } from "../support/app-fixture.mjs";

const token = "fixture-connector-api-secret";
const sshMaterial = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
  format: "pem",
  type: "pkcs1",
});
const sshPublic = utils.parseKey(sshMaterial).getPublicSSH();
const offeredFingerprint = "SHA256:" + createHash("sha256").update(sshPublic).digest("base64").replace(/=+$/, "");
let sshAuthAttempts = 0;
const ssh = new Server({ hostKeys: [sshMaterial] }, (client) => {
  client.on("error", () => {});
  client.on("authentication", (attempt) => {
    sshAuthAttempts++;
    attempt.reject();
  });
});
await new Promise((resolve, reject) => {
  ssh.once("error", reject);
  ssh.listen(0, "127.0.0.1", resolve);
});
const sshPort = ssh.address().port;
const repository = "ssh://git@127.0.0.1:" + sshPort + "/fixture.git";
let providerRequests = 0;
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname !== "/v1/models" || request.headers.get("authorization") !== "Bearer " + token)
      return new Response("fixture denied", { status: 401 });
    providerRequests++;
    return Response.json({ data: [{ id: "fixture-model" }] });
  },
});
const baseUrl = "http://127.0.0.1:" + provider.port + "/v1";
const app = await createAppFixture({
  startupTimeoutMs: 60000,
  extraEnvironment: () => ({
    PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]),
    PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + sshPort]),
  }),
});
const path = "/api/system/connectors";
try {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const unauthorized = await context.request.get(app.base + path);
    assert([401, 403].includes(unauthorized.status()));
    await app.signIn(context);
    const headers = { Origin: app.base };
    const policy = await context.request.get(app.base + path + "/git-access");
    assert.equal(policy.status(), 200);
    const locked = await policy.json();
    assert.equal(locked.managed, true);
    assert.deepEqual(locked.trusted, ["127.0.0.1:" + sshPort]);
    const override = await context.request.patch(app.base + path + "/git-access", {
      headers,
      data: { ...locked, mode: "public" },
    });
    assert.equal(override.status(), 403);
    const identity = await context.request.post(app.base + path + "/ssh-host-key", { headers, data: { repository } });
    assert.equal(identity.status(), 200, await identity.text());
    assert.equal((await identity.json()).fingerprint, offeredFingerprint);
    const deniedProbe = await context.request.post(app.base + path + "/ssh-host-key", {
      headers,
      data: { repository: "git@unapproved.invalid:repo.git" },
    });
    assert.equal(deniedProbe.status(), 403);
    const list = await context.request.get(app.base + path);
    assert.equal(list.status(), 200);
    assert.deepEqual(
      (await list.json()).types.map((type) => type.id),
      ["git-repository", "model-provider"],
    );
    const id = crypto.randomUUID(),
      input = {
        id,
        typeId: "model-provider",
        name: "Fixture model connection",
        revision: 0,
        enabled: true,
        settings: { baseUrl, protocol: "responses", model: "fixture-model" },
        credentials: { apiKey: token },
      };
    const crossSite = await context.request.post(app.base + path, {
      headers: { Origin: "https://untrusted.invalid" },
      data: input,
    });
    assert([401, 403].includes(crossSite.status()));
    const saved = await context.request.post(app.base + path, { headers, data: input });
    assert.equal(saved.status(), 201, await saved.text());
    const created = await saved.json();
    assert.equal(created.verification, "unverified");
    assert.equal(JSON.stringify(created).includes(token), false);
    const verified = await context.request.post(app.base + path + "/" + id + "/test", {
      headers,
      data: { revision: created.revision },
    });
    assert.equal(verified.status(), 200, await verified.text());
    const checked = await verified.json();
    assert.equal(checked.verification, "verified");
    assert.equal(providerRequests, 1);
    const catalog = await (await context.request.get(app.base + path)).json();
    assert.equal(JSON.stringify(catalog).includes(token), false);
    const disabled = await context.request.patch(app.base + path + "/" + id + "/enabled", {
      headers,
      data: { revision: checked.revision, enabled: false },
    });
    assert.equal(disabled.status(), 200, await disabled.text());
    const data = await disabled.json();
    assert.equal(data.enabled, false);
    const removed = await context.request.delete(app.base + path + "/" + id, {
      headers,
      data: { revision: data.revision },
    });
    assert.equal(removed.status(), 200, await removed.text());
    await context.close();
    console.log(
      "Real authenticated connector HTTP routes, origin checks, model verification, disable and delete passed.",
    );
  } finally {
    await browser.close();
  }
  const output = ".artifacts/system-connectors-browser";
  await mkdir(output, { recursive: true });
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [chromium, 1180, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height: 844 }, locale });
      await app.signIn(context);
      await context.addInitScript((locale) => {
        if (window === window.top) localStorage.setItem("panda-force-locale", locale);
      }, locale);
      const page = await context.newPage(),
        errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(app.base + "/tools/connectors");
      const add = page.locator("[data-connector-add]");
      await add.waitFor();
      await page.waitForFunction(() => !document.querySelector("[data-connector-add]")?.disabled);
      await add.click();
      const dialog = page.locator(".connector-editor");
      await dialog.locator('[name="connectorType"]').selectOption("git-repository");
      await dialog.locator("[data-connector-input=method]").selectOption("ssh");
      await dialog.locator('[name="repository"]').fill(repository);
      await dialog.locator("[data-connector-observe-host]").click();
      const review = page.locator(".confirmation-dialog");
      await review.filter({ hasText: offeredFingerprint }).waitFor();
      await page.screenshot({ path: output + "/host-key-" + locale + ".png" });
      // Declining first contact cannot add a host key.
      await review.locator('button[type="submit"]').first().click();
      assert.equal(await dialog.locator('[name="fingerprint"]').inputValue(), "");
      assert.equal(await dialog.locator('[name="fingerprint"]').evaluate((input) => input.readOnly), true);
      await dialog.locator('[name="connectorName"]').fill("SSH fixture " + locale);
      await dialog.locator('[name="privateKey"]').fill(sshMaterial);
      // Save itself discovers the host key and continues after confirmation, without copying anything.
      await dialog.locator('button[type="submit"]').click();
      await review.filter({ hasText: offeredFingerprint }).waitFor();
      await review.locator("button.primary").click();
      await dialog.waitFor({ state: "hidden" });
      const sshRow = page.locator(".connector-connection-row").filter({ hasText: "SSH fixture " + locale });
      await sshRow.waitFor();
      const savedSSH = (await (await context.request.get(app.base + path)).json()).connections[0];
      assert.equal(savedSSH.settings.fingerprint, offeredFingerprint);
      assert.equal(savedSSH.settings.hostKey, "ssh-rsa " + sshPublic.toString("base64"));
      assert.equal(savedSSH.verification, "unverified");
      await sshRow.locator('[data-connector-action="delete"]').click();
      await page.locator(".confirmation-dialog button.danger").click();
      await sshRow.waitFor({ state: "hidden" });
      await add.click();
      await dialog.locator('[name="connectorType"]').selectOption("model-provider");
      await dialog.locator('[name="connectorName"]').fill("Model fixture " + locale);
      await dialog.locator('[name="baseUrl"]').fill(baseUrl);
      await dialog.locator('[name="protocol"]').selectOption("responses");
      await dialog.locator('[name="model"]').fill("fixture-model");
      await dialog.locator('[name="apiKey"]').fill(token);
      await page.screenshot({ path: output + "/editor-" + locale + ".png" });
      await dialog.locator('button[type="submit"]').click();
      await dialog.waitFor({ state: "hidden" });
      const row = page.locator(".connector-connection-row").filter({ hasText: "Model fixture " + locale });
      await row.waitFor();
      await row.locator('[data-connector-action="test"]').click();
      const api = () => context.request.get(app.base + path).then((response) => response.json());
      await page.waitForFunction(() => !document.querySelector('[data-connector-action="test"]')?.disabled);
      assert.equal((await api()).connections[0].verification, "verified");
      await page.screenshot({ path: output + "/list-" + locale + ".png" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      // A verified model connector is now selectable by the discovered local Codex profile.
      const connection = (await api()).connections[0];
      await page.goto(app.base + "/settings/agent");
      const settings = page.locator("#settingsDialog");
      await settings.locator("[data-harness-add]").click();
      const runtimeForm = settings.locator(".harness-form");
      const title = "Connected runtime " + locale;
      await runtimeForm.locator('[name="runtimeName"]').fill(title);
      await runtimeForm.locator('[name="profileId"]').selectOption("codex-model-connector");
      await runtimeForm.locator('[name="modelConnectorId"]').selectOption(connection.id);
      await page.screenshot({ path: output + "/runtime-" + locale + ".png" });
      await runtimeForm.locator('button[type="submit"]').click();
      const savedRuntime = settings.locator(".harness-runtime-row").filter({ hasText: title });
      await savedRuntime.waitFor();
      const editRuntime = await (await context.request.get(app.base + "/api/harness-runtimes")).json();
      const runtime = editRuntime.runtimes.find((item) => item.name === title);
      assert.equal(runtime.modelConnectorId, connection.id);
      assert.equal(JSON.stringify(editRuntime).includes(token), false);
      await savedRuntime.locator("[data-runtime-edit]").click();
      assert.equal(await runtimeForm.locator('[name="modelConnectorId"]').isDisabled(), true);
      await runtimeForm.locator("[data-harness-remove]").click();
      await page.locator(".confirmation-dialog button.danger").click();
      await savedRuntime.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.goto(app.base + "/tools/connectors");
      await row.waitFor();
      await row.locator('[data-connector-action="edit"]').click();
      await dialog.locator('[name="connectorName"]').fill("Updated fixture " + locale);
      assert.equal(await dialog.locator('[name="apiKey"]').inputValue(), "");
      await dialog.locator('button[type="submit"]').click();
      await dialog.waitFor({ state: "hidden" });
      const updated = page.locator(".connector-connection-row").filter({ hasText: "Updated fixture " + locale });
      await updated.waitFor();
      await updated.locator('[data-connector-action="enabled"]').click();
      await page.waitForFunction(() => !document.querySelector('[data-connector-action="enabled"]')?.disabled);
      assert.equal((await api()).connections[0].enabled, false);
      await updated.locator('[data-connector-action="enabled"]').click();
      await page.waitForFunction(() => !document.querySelector('[data-connector-action="enabled"]')?.disabled);
      assert.equal((await api()).connections[0].enabled, true);
      await updated.locator('[data-connector-action="delete"]').click();
      await page.locator(".confirmation-dialog button.danger").click();
      await updated.waitFor({ state: "hidden" });
      assert.equal((await api()).connections.length, 0);
      assert.equal(
        await page.evaluate((secret) => JSON.stringify(Object.entries(localStorage)).includes(secret), token),
        false,
      );
      assert.deepEqual(errors, []);
      await context.close();
      console.log(
        locale,
        width,
        "plugin-generated connector and native runtime binding, create, test, rename, disable/enable, delete passed",
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.dispose();
  provider.stop(true);
  await new Promise((resolve) => ssh.close(resolve));
  assert.equal(sshAuthAttempts, 0);
}
