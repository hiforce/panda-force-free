import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { CredentialCipher } from "../../src/server/security/crypto/cipher.ts";
import { SystemConnectorRegistry } from "../../src/server/system-connectors/registry.ts";
import { installedConnectorTypes } from "../../src/server/system-connectors/type-catalog.ts";
import { gitConnectorAdapter } from "../../src/server/system-connectors/git-adapter.ts";
import { modelConnectorAdapter } from "../../src/server/system-connectors/model-adapter.ts";
import { createGitWorkspaceFeature } from "../../src/server/system-connectors/git-workspace-feature.ts";

const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "panda-git-https-workspace-"));
const cert = join(root, "cert.pem"),
  key = join(root, "key.pem");
const admin = { owner: "fixture", administrator: true };
const env = {
  PATH: process.env.PATH,
  HOME: root,
  LC_ALL: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};
const git = async (cwd, ...args) =>
  (await run("git", args, { cwd, env, timeout: 20000, maxBuffer: 1024 * 1024 })).stdout.trim();
const repositories = join(root, "repos"),
  bare = join(repositories, "fixture.git"),
  seed = join(root, "seed"),
  checkout = join(root, "checkout");
let feature,
  store,
  server,
  authorized = 0,
  writes = 0;
let token = "fixture-https-credential";
try {
  await mkdir(repositories);
  await git(root, "init", "--bare", "--initial-branch=master", bare);
  await git(bare, "config", "http.receivepack", "true");
  await git(root, "init", "--initial-branch=master", seed);
  await writeFile(join(seed, "file.txt"), "initial\n");
  await git(seed, "add", "file.txt");
  await git(seed, "commit", "-m", "Initial");
  await git(seed, "push", bare, "master");
  await git(root, "clone", bare, checkout);
  await run(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { env, cwd: root, timeout: 15000 },
  );
  const ca = await readFile(cert, "utf8");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    async fetch(request) {
      if (
        request.headers.get("authorization") !==
        "Basic " + Buffer.from("git.user@example.test:" + token).toString("base64")
      )
        return new Response("Authenticate", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="fixture"' } });
      const url = new URL(request.url);
      assert(/^\/fixture\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(url.pathname));
      authorized++;
      if (url.pathname.endsWith("/git-receive-pack")) writes++;
      const input = Buffer.from(await request.arrayBuffer());
      const child = Bun.spawn(["git", "http-backend"], {
        cwd: root,
        env: {
          ...env,
          GIT_PROJECT_ROOT: repositories,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: request.method,
          CONTENT_TYPE: request.headers.get("content-type") ?? "",
          CONTENT_LENGTH: String(input.length),
          REMOTE_USER: "git",
          HTTP_GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
        },
        stdin: input,
        stdout: "pipe",
        stderr: "ignore",
      });
      const data = Buffer.from(await new Response(child.stdout).arrayBuffer());
      assert.equal(await child.exited, 0);
      let index = data.indexOf("\r\n\r\n"),
        skip = 4;
      if (index < 0) {
        index = data.indexOf("\n\n");
        skip = 2;
      }
      assert(index >= 0);
      const headers = {};
      let status = 200;
      for (const line of data.subarray(0, index).toString("utf8").split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const name = line.slice(0, colon).toLowerCase(),
          value = line.slice(colon + 1).trim();
        if (name === "status") status = Number(value.split(" ")[0]);
        else headers[name] = value;
      }
      return new Response(data.subarray(index + skip), { status, headers });
    },
  });
  const repository = "https://127.0.0.1:" + server.port + "/fixture.git";
  await git(checkout, "remote", "set-url", "origin", repository);
  const original = await readFile(join(checkout, ".git/config"), "utf8");
  const environment = {
    PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + server.port]),
    PANDA_FORCE_GIT_SSH_PORT: "0",
    PANDA_FORCE_GIT_HTTP_PORT: "0",
  };
  store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  const cipher = new CredentialCipher({ load: async () => ({ id: "fixture", bytes: Buffer.alloc(32, 7) }) });
  const registry = new SystemConnectorRegistry(
    store,
    cipher,
    installedConnectorTypes(
      new Map([
        [
          "git-repository",
          () =>
            gitConnectorAdapter(environment, async (invocation) => {
              await run(
                "git",
                [
                  "-c",
                  "credential.helper=",
                  "-c",
                  "http.followRedirects=false",
                  "ls-remote",
                  "--",
                  invocation.repository,
                ],
                { cwd: invocation.directory, env: { ...invocation.env, GIT_SSL_CAINFO: cert }, timeout: 15000 },
              );
            }),
        ],
        ["model-provider", () => modelConnectorAdapter(environment)],
      ]),
    ),
  );
  const input = {
    id: randomUUID(),
    typeId: "git-repository",
    name: "Fixture HTTPS",
    enabled: true,
    revision: 0,
    settings: { method: "https", repository, username: "git.user@example.test" },
    credentials: { token },
  };
  const hostLogin = await registry.save(admin, {
    ...input,
    id: randomUUID(),
    settings: { method: "https", username: input.settings.username },
  });
  assert.equal(hostLogin.verification, "unverified");
  assert((await registry.listByCapability(admin, "project-git-checkout")).some((item) => item.id === hostLogin.id));
  await assert.rejects(registry.resolveByCapability(admin, hostLogin.id, "git-workspace"), { code: "unverified" });
  const resolved = await registry.resolveByCapability(admin, hostLogin.id, "project-git-checkout");
  const { gitTarget, GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.ts");
  const { withGitCredential } = await import("../../src/server/system-connectors/git-adapter.ts");
  await withGitCredential(
    new GitEndpointPolicy(environment),
    gitTarget(resolved.configuration.settings, repository),
    resolved.credentials,
    async (invocation) => {
      await run(
        "git",
        ["-c", "credential.helper=", "-c", "http.followRedirects=false", "ls-remote", "--", invocation.repository],
        { cwd: invocation.directory, env: { ...invocation.env, GIT_SSL_CAINFO: cert }, timeout: 15000 },
      );
    },
  );
  await registry.remove(admin, hostLogin.id, hostLogin.revision);
  const created = await registry.save(admin, input);
  const verified = await registry.test(admin, input.id, created.revision);
  assert.equal(verified.verification, "verified");
  const start = () =>
    createGitWorkspaceFeature({
      metadata: store,
      cipher,
      registry,
      allows: (path) => path === checkout,
      env: environment,
      send: (url, options) => fetch(url, { ...options, tls: { ca } }),
    });
  feature = await start();
  assert(feature.available);
  const bound = await feature.bindings.bind(admin, { connectorId: input.id, workspace: checkout, access: "read" });
  const local = await readFile(join(checkout, ".git/panda-connector.conf"), "utf8");
  assert(!local.includes(token));
  const effective = await git(checkout, "remote", "get-url", "origin");
  const beforeInvalid = authorized;
  assert.equal((await fetch(effective + "/not-a-git-operation")).status, 404);
  assert.equal(
    (await fetch(effective.replace(/[a-f0-9]{64}$/, "f".repeat(64)) + "/info/refs?service=git-upload-pack")).status,
    403,
  );
  assert.equal(authorized, beforeInvalid);

  await writeFile(join(seed, "file.txt"), "new\n");
  await git(seed, "add", "file.txt");
  await git(seed, "commit", "-m", "Update");
  await git(seed, "push", bare, "master");
  await git(checkout, "pull", "--ff-only");
  assert.equal(await readFile(join(checkout, "file.txt"), "utf8"), "new\n");
  await assert.rejects(git(checkout, "push", "origin", "master"));
  assert.equal(writes, 0);
  const disabled = await registry.setEnabled(admin, input.id, verified.revision, false);
  const before = authorized;
  await assert.rejects(git(checkout, "ls-remote", "origin"));
  assert.equal(authorized, before);
  const enabled = await registry.setEnabled(admin, input.id, disabled.revision, true);
  token = "fixture-new-https-credential";
  const rotated = await registry.save(admin, { ...input, revision: enabled.revision, credentials: { token } });
  await assert.rejects(git(checkout, "ls-remote", "origin"));
  assert.equal((await registry.test(admin, input.id, rotated.revision)).verification, "verified");
  await feature.close();
  feature = await start();
  await git(checkout, "ls-remote", "origin");
  assert.deepEqual(await feature.bindings.remove(admin, bound.id, bound.revision), { removed: true });
  assert.equal(await readFile(join(checkout, ".git/config"), "utf8"), original);
  const writable = await feature.bindings.bind(admin, {
    connectorId: input.id,
    workspace: checkout,
    access: "read-write",
  });
  await writeFile(join(checkout, "added.txt"), "local file\n");
  await git(checkout, "add", "added.txt");
  await git(checkout, "commit", "-m", "Added");
  await git(checkout, "push", "origin", "master");
  assert.equal(writes, 1);
  assert.equal(await git(bare, "show", "master:added.txt"), "local file");
  assert.deepEqual(await feature.bindings.remove(admin, writable.id, writable.revision), { removed: true });
  console.log(
    "Real Git smart HTTPS with a fixture CA passed pull, push scope, token rotation, restart and revocation.",
  );
} finally {
  await feature?.close();
  server?.stop(true);
  await store?.close();
  await rm(root, { recursive: true, force: true });
}
