import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Server, utils } from "ssh2";
import { chromium, webkit } from "playwright";
import { createAppFixture } from "../support/app-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "panda-project-git-"));
const run = promisify(execFile),
  env = {
    PATH: process.env.PATH,
    HOME: root,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.test",
  };
const git = async (cwd, ...args) => (await run("git", args, { cwd, env, timeout: 20000 })).stdout.trim();
const projectRoots = new Map([
  ["project-a", join(root, "project-a")],
  ["project-b", join(root, "project-b")],
  ["project-link", join(root, "project-link")],
]);
const repositories = new Map();
const key = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs1" });
const host = key(),
  credential = key(),
  identity = utils.parseKey(credential),
  bytes = utils.parseKey(host).getPublicSSH();
const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
let containerIdentity, agentPid;
const agentDir = join(root, "agent");
const useAgent = process.env.TEST_GIT_AGENT === "1";
let app,
  bundle,
  server,
  remoteOperations = 0;
try {
  for (const path of projectRoots.values()) await mkdir(path);
  await writeFile(join(projectRoots.get("project-a"), "existing.txt"), "preserve");
  for (const name of ["one", "two"]) {
    const bare = join(root, name + ".git"),
      seed = join(root, "seed-" + name);
    await git(root, "init", "--bare", "--initial-branch=master", bare);
    await git(root, "init", "--initial-branch=master", seed);
    await writeFile(join(seed, "README.md"), name + "\n");
    await git(seed, "add", "README.md");
    await git(seed, "commit", "-m", "Initial");
    await git(seed, "push", bare, "master");
    repositories.set("/" + name + ".git", bare);
    repositories.set("/team/" + name + ".git", bare);
  }
  server = new Server({ hostKeys: [host] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      const signer =
        ctx.method === "publickey" && containerIdentity && ctx.key.data.equals(containerIdentity.getPublicSSH())
          ? containerIdentity
          : identity;
      if (
        ctx.username === "git" &&
        ctx.method === "publickey" &&
        ctx.key.data.equals(signer.getPublicSSH()) &&
        (!ctx.signature || signer.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)
      )
        ctx.accept();
      else ctx.reject();
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        const session = accept();
        session.on("exec", (accept, reject, info) => {
          const match = /^(git-upload-pack|git-receive-pack) '(\/[^']+)'$/.exec(info.command);
          const bare = match && repositories.get(match[2]);
          if (!match || !bare) return reject();
          remoteOperations++;
          const channel = accept(),
            child = spawn("git", [match[1].slice(4), bare], { env, stdio: ["pipe", "pipe", "pipe"] });
          channel.on("error", () => child.kill());
          child.on("error", () => {
            channel.exit(1);
            channel.end();
          });
          channel.pipe(child.stdin);
          child.stdout.pipe(channel, { end: false });
          child.stderr.pipe(channel.stderr, { end: false });
          child.once("close", (code) => {
            channel.exit(code ?? 1);
            channel.end();
          });
          channel.once("close", () => child.kill());
        });
      }),
    );
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  // Verify the same bundled server form used by the deployment image, including the
  // source helper location generated into the checkout's local transport config.
  bundle = await mkdtemp(join(process.cwd(), ".artifacts", "project-git-bundle-"));
  const built = await Bun.build({
    entrypoints: ["src/server/main.ts"],
    target: "bun",
    external: ["ssh2"],
    outdir: bundle,
  });
  assert(built.success, JSON.stringify(built.logs));
  const shared = process.env.TEST_SHARED_GIT === "1";
  if (useAgent) {
    assert(shared);
    await mkdir(agentDir, { mode: 0o700 });
    const socket = join(agentDir, "agent.sock");
    const agent = await run("ssh-agent", ["-s", "-a", socket]);
    agentPid = Number(/SSH_AGENT_PID=(\d+)/.exec(agent.stdout)[1]);
    const fixtureKey = join(root, "identity");
    await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", fixtureKey]);
    await run("ssh-add", [fixtureKey], { env: { ...env, SSH_AUTH_SOCK: socket } });
    const publicKey = await readFile(fixtureKey + ".pub", "utf8");
    await writeFile(join(agentDir, "identity.pub"), publicKey);
    containerIdentity = utils.parseKey(publicKey);
  }
  app = await createAppFixture({
    serverEntry: join(bundle, "main.js"),
    startupTimeoutMs: 60000,
    extraEnvironment: ({ dir }) => ({
      PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + port, "e.coding.net:443"]),
      PANDA_FORCE_BROWSE_ROOTS: dir,
      ...(useAgent ? { PANDA_FORCE_GIT_AGENT_DIR: agentDir } : {}),
      ...(shared ? { PANDA_FORCE_GIT_CHECKOUT_ONLY: "true" } : {}),
    }),
  });
  const output = ".artifacts/project-git-connectors";
  await mkdir(output, { recursive: true });
  let ids = [];
  const legacyId = randomUUID();
  for (const [engine, width, locale] of [
    [chromium, 1440, "en"],
    [webkit, 430, "zh-CN"],
    [webkit, 390, "zh-HK"],
    [webkit, 320, "zh-TW"],
  ]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({
        viewport: { width, height: 932 },
        locale,
        isMobile: width < 768,
        hasTouch: width < 768,
      });
      await app.signIn(context);
      const api = async (path, data, method = data ? "POST" : "GET") => {
        const response = await context.request.fetch(app.base + path, {
          method,
          headers: { Origin: app.base },
          ...(data ? { data } : {}),
        });
        assert(response.ok(), path + ": " + response.status() + " " + (await response.text()));
        return response.json();
      };
      const path = "/api/system/connectors";
      if (!ids.length) {
        for (const name of ["one", "two"]) {
          const id = randomUUID(),
            repository = "ssh://git@127.0.0.1:" + port + "/" + name + ".git";
          const saved = await api(path, {
            id,
            typeId: "git-repository",
            revision: 0,
            name,
            enabled: true,
            settings: { method: "ssh", repository, hostKey: "ssh-rsa " + bytes.toString("base64"), fingerprint },
            credentials: { privateKey: credential },
          });
          assert.equal((await api(path + "/" + id + "/test", { revision: saved.revision })).verification, "verified");
          ids.push(id);
        }
      }
      const code = "git-" + locale.toLowerCase(),
        catalog = await api("/api/projects");
      const project = (
        await api("/api/projects", { name: "Git project " + locale, code, revision: catalog.revision })
      ).projects.find((p) => p.code === code);
      assert(project);
      await context.addInitScript((locale) => {
        if (location.protocol.startsWith("http")) {
          localStorage.setItem("panda-force-locale", locale);
          localStorage.setItem("panda-force-theme", locale === "en" ? "silk" : "aurora");
        }
      }, locale);
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      if (shared) {
        if (!containerIdentity) {
          await page.route(
            "**/api/system/connectors/container-ssh-key",
            (route) => route.fulfill({ status: 503, json: {} }),
            { times: 1 },
          );
        }
        await page.goto(app.base + "/settings/ssh-public-key");
        const card = page.locator('[data-settings-view="ssh-public-key"]');
        if (!containerIdentity) {
          await card.locator("[data-key-action]:enabled").click();
          await card.locator("[data-key-action]:enabled").filter({ hasText: "Generate" }).click();
        }
        await card.locator("textarea").waitFor();
        if (useAgent) {
          assert((await card.locator("[data-key-help]").innerText()).length > 0);
          assert.equal((await api(path + "/container-ssh-key")).key.hostAgent, true);
        }
        const publicKey = await card.locator("textarea").inputValue();
        assert.match(publicKey, /^ssh-ed25519 [a-zA-Z0-9+/=]+$/);
        if (containerIdentity)
          assert.equal(publicKey, "ssh-ed25519 " + containerIdentity.getPublicSSH().toString("base64"));
        containerIdentity = utils.parseKey(publicKey);
        await page.evaluate(() =>
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async (value) => {
                window.testCopiedKey = value;
              },
            },
          }),
        );
        await card.locator("[data-key-action]").click();
        assert.equal(await page.evaluate(() => window.testCopiedKey), publicKey);
        assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        await page.screenshot({ path: output + "/public-key-" + locale + ".png" });
        await page.goto(app.base + "/settings/credentials#git");
        const hub = page.locator('[data-settings-content="credentials"]');
        await hub.locator("[data-connector-add]:enabled").waitFor();
        await hub.locator("[data-connector-add]").click();
        const login = page.locator(".connector-editor[open]");
        await login.locator("[name=connectorName]").fill("Git " + locale);
        assert.equal(await login.locator("[name=repository]").isVisible(), false);
        await login.locator("[name=username]").fill("fixture@example.test");
        await login.locator("[name=token]").fill("fixture password");
        await page.screenshot({ path: output + "/login-" + locale + ".png" });
        assert.equal(await login.locator("[data-connector-input=repositoryScope]").count(), 0);
        await login.locator("button[type=submit]").click();
        await login.waitFor({ state: "hidden" });
        const stored = (await api(path)).connections.find((c) => c.name === "Git " + locale);
        assert.equal(stored.verification, "unverified");
        assert.equal(stored.settings.repository, undefined);
        assert(!JSON.stringify(stored).includes("fixture password"));
        await hub.locator("[data-connector-add]:enabled").waitFor();
        if (locale === "en") {
          const exact = await api(path, {
            id: randomUUID(),
            typeId: "git-repository",
            revision: 0,
            name: "HTTPS test",
            enabled: false,
            settings: {
              repository: "https://e.coding.net/team/project/repository.git",
              username: "tester@example.test",
              method: "https",
              repositoryScope: "group",
            },
            credentials: { token: "fixture pass" },
          });
          assert.equal(exact.settings.repositoryScope, "group");
          await hub.locator("[data-connector-add]").click();
          const editor = page.locator(".connector-editor[open]");
          await editor.locator("[name=connectorName]").fill("Shared team credential");
          assert.equal(await editor.locator("[name=repository]").isVisible(), false);
          assert.equal(await editor.locator("[data-connector-input=method]").inputValue(), "https");
          await editor.locator("[data-connector-input=method]").selectOption("ssh");
          await editor.locator("[name=repository]").fill("ssh://git@127.0.0.1:" + port + "/team/one.git");
          assert.equal(await editor.locator("[name=repositoryScope]").count(), 0);
          await editor.locator("[data-use-container-key]").check();
          await editor.locator("[data-container-key] summary").waitFor();
          assert(await editor.locator("[name=privateKey]").isHidden());
          await editor.locator("[data-use-container-key]").uncheck();
          await editor.locator("[name=privateKey]").fill(credential);
          await editor.locator("button[type=submit]").click();
          await page.locator(".confirmation-dialog").filter({ hasText: fingerprint }).locator("button.primary").click();
          await editor.waitFor({ state: "hidden" });
          await hub.locator("[data-connector-action=test]:enabled").first().waitFor();
          const found = (await api(path)).connections.find((c) => c.name === "Shared team credential");
          assert.equal(found.verification, "verified");
          ids[0] = found.id;
        }
        await page.screenshot({ path: output + "/credentials-" + locale + ".png" });
        assert(await hub.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        for (const kind of ["model", "storage", "ssh", "personal"])
          await hub.locator("[data-credential-kind=" + kind + "]").click();
        await hub.locator("[data-credential-add]").waitFor();
        if (locale === "en") {
          const repository = "ssh://git@127.0.0.1:" + port + "/two.git";
          const legacy = await api(path, {
            id: legacyId,
            revision: 0,
            typeId: "git-repository",
            enabled: true,
            name: "SSH · " + repository,
            settings: { method: "ssh", repository, hostKey: "ssh-rsa " + bytes.toString("base64"), fingerprint },
            containerKeyFingerprint: (await api(path + "/container-ssh-key")).key.fingerprint,
          });
          assert.equal(
            (await api(path + "/" + legacyId + "/test", { revision: legacy.revision })).verification,
            "verified",
          );
        }
        await hub.locator("[data-credential-kind=git]").click();
        const group = hub.locator("details[data-local-bindings]");
        await group.locator("summary").waitFor();
        assert.equal(await group.evaluate((node) => node.open), false);
        await group.locator("summary").click();
        await group
          .locator('[data-connector-id="' + legacyId + '"]')
          .first()
          .waitFor();
        await page.goto(app.base + "/project?id=" + project.id);
        await page.locator('a[href*="tab=code"]').first().click();
        const panel = page.locator("[data-repo-project]");
        const add = panel.locator("[data-repo-add]:enabled");
        const dialog = page.locator(".repo-editor[open]");
        const keyProject = (
          await api("/api/projects", {
            name: "Key " + locale,
            code: "key-" + code,
            revision: (await api("/api/projects")).revision,
          })
        ).projects.find((p) => p.code === "key-" + code);
        await page.goto(app.base + "/project?id=" + keyProject.id);
        await page.locator('a[href*="tab=code"]').first().click();
        await add.click();
        assert.equal(await dialog.locator("[data-credential]").inputValue(), "container-ssh");
        await dialog.locator("[data-url]").fill("ssh://git@127.0.0.1:" + port + "/one.git");
        const disclosure = dialog.locator("[data-container-key] summary");
        await disclosure.click();
        await dialog.locator("[data-container-key] textarea").waitFor();
        assert.equal(await dialog.locator("textarea").inputValue(), publicKey);
        await disclosure.click();
        assert(
          await dialog.evaluate((el) => {
            const url = el.querySelector("[data-url]").getBoundingClientRect();
            const field = el.querySelector("[data-credential]").getBoundingClientRect();
            const panel = el.querySelector("[data-container-key]").getBoundingClientRect();
            return url.bottom <= field.top && field.bottom <= panel.top && el.scrollWidth <= el.clientWidth + 1;
          }),
        );
        await page.screenshot({ path: output + "/reuse-" + locale + ".png" });
        assert(await dialog.locator("[data-auto]").isChecked());
        await dialog.locator("[type=submit]").click();
        await page.locator(".confirmation-dialog").filter({ hasText: fingerprint }).locator("button.primary").click();
        await panel.locator("[data-repo-action=pull]:enabled").waitFor();
        await panel.locator("[data-repo-action=pull]").click();
        await panel.locator("[data-state=busy]").waitFor();
        await panel.locator("[data-state=ready]").waitFor();
        await page.goto(app.base + "/project?id=" + project.id);
        await page.locator('a[href*="tab=code"]').first().click();
        await add.waitFor();
        assert.equal(await dialog.count(), 0);
        await add.click();
        const selector = dialog.locator("[data-credential]");
        assert.equal(await selector.inputValue(), "container-ssh");
        assert.equal(await dialog.locator("[data-url]").inputValue(), "");
        const linked = (await api(path)).connections.filter((item) => item.containerKeyFingerprint);
        assert.deepEqual(
          linked.map((item) => item.id),
          [legacyId],
        );
        assert.equal(await selector.locator('option[value="' + legacyId + '"]').count(), 0);
        assert.equal(await selector.locator("option[value='container-ssh']").count(), 1);

        await selector.selectOption(stored.id);
        await dialog.locator("[data-url]").fill("https://e.coding.net/team/project/example.git");
        const auto = dialog.locator("[data-auto]");
        assert(await auto.isChecked());
        await auto.uncheck();
        await page.screenshot({ path: output + "/editor-" + locale + ".png" });
        await dialog.locator("[type=submit]").click();
        await panel.locator("[data-repo-action=download]").waitFor();
        await page.reload();
        await panel.locator("[data-repo-action=download]").waitFor();
        await add.click();
        await dialog.locator("[data-credential]").selectOption(ids[0]);
        assert(await auto.isChecked());
        await dialog.locator("[type=submit]").click();
        await panel.locator("[data-repo-action=pull]:enabled").waitFor();
        await panel.locator("[data-repo-check]").click();
        await page.waitForFunction(() => document.querySelector("[data-repo-status]")?.textContent);
        assert.equal(await panel.locator("[data-repo-id]").count(), 2);
        await page.screenshot({ path: output + "/management-" + locale + ".png" });
        assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        await panel.locator("[data-repo-action=pull]").click();
        await panel.locator("[data-state=busy]").waitFor();
        await panel.locator("[data-state=ready]").waitFor();
        await panel.locator("[data-repo-action=remove]").first().click();
        await page.locator(".confirmation-dialog button.danger").click();
        await page.waitForFunction(() => document.querySelectorAll("[data-repo-id]").length === 1);
      }
      await page.goto(app.base + "/new?project=" + project.id);
      await page.locator("#workspacePreparation").waitFor({ state: "hidden" });
      await page.locator("#prompt").fill("Keep me as a draft");
      const plus = page.locator('[data-composer-control="add"]'),
        picker = page.locator(".project-connector-picker[open]"),
        menu = page.locator(".composer-add-menu[open]");
      const open = async () => {
        await plus.click();
        await menu.locator("[data-add-connectors]").click();
        await picker.waitFor();
      };
      const checkout = async (index) => {
        await open();
        await picker.locator('[data-project-connector-select="' + ids[shared ? 0 : index] + '"]').click();
        await picker.locator("[data-project-code-destination]").waitFor();
        if (shared && index === 1) await picker.locator("[name=repository]").fill("two.git");
        assert.equal(
          await picker.locator("[data-project-code-destination]").innerText(),
          "code/" + ["one", "two"][index],
        );
        await page.screenshot({ path: output + "/confirm-" + locale + ".png" });
        await picker.locator("form button[type=submit]").click();
        await page.waitForFunction(
          (index) =>
            globalThis.__pandaForceDebug.state.composerAttachments.filter((item) => item.status === "ready").length ===
            index + 1,
          index,
        );
      };
      await plus.click();
      assert(
        await menu.locator("[data-add-connectors]").evaluate((node) => {
          const row = node.getBoundingClientRect(),
            sibling = node.parentElement.querySelector("[data-add-documents]").getBoundingClientRect();
          return (
            getComputedStyle(node).display === "flex" && Math.abs(row.width - sibling.width) <= 1 && row.height <= 76
          );
        }),
      );
      await page.screenshot({ path: output + "/menu-" + locale + ".png" });
      await menu.locator("[data-add-close]").click();
      await checkout(0);
      await checkout(1);
      const data = await api(path + "/projects/" + project.id + "/git");
      assert.deepEqual(data.checkouts.map((b) => b.relativePath).sort(), ["code/one", "code/two"]);
      for (const b of data.checkouts)
        assert.equal(await readFile(join(b.workspace, "README.md"), "utf8"), b.relativePath.slice(5) + "\n");
      if (shared) assert(data.checkouts.every((b) => b.checkoutOnly));
      else
        for (const b of data.checkouts)
          assert((await git(b.workspace, "ls-remote", "origin")).includes("refs/heads/master"));
      assert.equal(await page.locator("#prompt").inputValue(), "Keep me as a draft");
      await open();
      await picker.locator("[data-project-checkout]").first().waitFor();
      assert.equal(await picker.locator("[data-project-checkout]").count(), 2);
      await page.screenshot({ path: output + "/bound-" + locale + ".png" });
      assert(
        await picker.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.left >= 0 &&
            r.right <= innerWidth + 1 &&
            r.bottom <= innerHeight + 1 &&
            el.scrollWidth <= el.clientWidth + 1
          );
        }),
      );
      await picker.locator("[data-project-connector-close]").click();
      assert.deepEqual(errors, []);
      await context.close();
      console.log("Project Git picker verified:", locale, width);
    } finally {
      await browser.close();
    }
  }
  assert(remoteOperations >= 8, "Each project cloned both repositories over real SSH");
} finally {
  if (agentPid) process.kill(agentPid);
  await app?.dispose();
  if (bundle) await rm(bundle, { recursive: true, force: true });
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
