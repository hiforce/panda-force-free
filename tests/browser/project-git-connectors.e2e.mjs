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
  }
  server = new Server({ hostKeys: [host] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (
        ctx.username === "git" &&
        ctx.method === "publickey" &&
        ctx.key.data.equals(identity.getPublicSSH()) &&
        (!ctx.signature || identity.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)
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
  app = await createAppFixture({
    serverEntry: join(bundle, "main.js"),
    startupTimeoutMs: 60000,
    extraEnvironment: ({ dir }) => ({
      PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + port]),
      PANDA_FORCE_BROWSE_ROOTS: dir,
    }),
  });
  const output = ".artifacts/project-git-connectors";
  await mkdir(output, { recursive: true });
  let ids = [];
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
        await picker.locator('[data-project-connector-select="' + ids[index] + '"]').click();
        await picker.locator("[data-project-code-destination]").waitFor();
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
  await app?.dispose();
  if (bundle) await rm(bundle, { recursive: true, force: true });
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
