import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import { promisify } from "node:util";
import { Server, utils } from "ssh2";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.ts";
import { createGitWorkspaceFeature } from "../../src/server/system-connectors/git-workspace-feature.ts";
import { ProjectGitCheckouts } from "../../src/server/system-connectors/project-git-checkouts.ts";
import { GitEndpointPolicy } from "../../src/server/system-connectors/git-settings.ts";

const root = await mkdtemp(join(tmpdir(), "panda-project-git-"));
const admin = { owner: "fixture-admin", administrator: true },
  member = { owner: "fixture-member", administrator: false };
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
let feature,
  service,
  store,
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
    repositories.set("/team/" + name + ".git", bare);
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
  const port = server.address().port,
    environment = {
      PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + port]),
      PANDA_FORCE_GIT_SSH_PORT: "0",
      PANDA_FORCE_GIT_HTTP_PORT: "0",
    };
  store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  const connectors = createSystemConnectorFeature({
    stateRoot: root,
    metadata: store,
    principal: () => admin,
    env: environment,
  });
  const ids = [];
  for (const name of ["one", "two"]) {
    const id = randomUUID(),
      repository = "ssh://git@127.0.0.1:" + port + "/team/" + name + ".git";
    const saved = await connectors.registry.save(admin, {
      id,
      typeId: "git-repository",
      revision: 0,
      name,
      enabled: true,
      settings: {
        method: "ssh",
        repository,
        ...(name === "one" ? { repositoryScope: "group" } : {}),
        hostKey: "ssh-rsa " + bytes.toString("base64"),
        fingerprint,
      },
      credentials: { privateKey: credential },
    });
    assert.equal((await connectors.registry.test(admin, id, saved.revision)).verification, "verified");
    ids.push(id);
  }
  const allows = (path) =>
    [...projectRoots.values()].some((dir) => {
      const tail = relative(dir, path);
      return !isAbsolute(tail) && tail !== ".." && !tail.startsWith(".." + sep);
    });
  const projectMatches = async (project, workspace, path) =>
    projectRoots.has(project) && join(projectRoots.get(project), path) === workspace;
  const shared = process.env.TEST_SHARED_GIT === "1";
  const start = async () => {
    feature = await createGitWorkspaceFeature({
      metadata: store,
      cipher: connectors.cipher,
      registry: connectors.registry,
      env: shared ? { ...environment, PANDA_FORCE_HARNESS_PROCESS_SOCKET: "/fixture.sock" } : environment,
      allows,
      projectMatches,
    });
    assert.equal(feature.available, !shared);
    assert.equal(feature.projectCheckoutOnly, shared);
    service = new ProjectGitCheckouts(
      store,
      connectors.registry,
      feature.bindings,
      () => (feature.projectCheckoutOnly ? "checkout-only" : feature.available),
      async (owner, project) => {
        if (owner !== admin.owner || !projectRoots.has(project)) throw Error("Denied");
        return projectRoots.get(project);
      },
      allows,
      new GitEndpointPolicy(environment),
    );
    await service.recover();
  };
  await start();
  assert.equal((await service.catalog(admin, "project-a")).connectors.length, 2);
  await assert.rejects(service.catalog(member, "project-a"), { code: "forbidden" });
  await assert.rejects(service.catalog(admin, "unknown"), { code: "forbidden" });
  const login = await connectors.registry.save(admin, {
    id: randomUUID(),
    typeId: "git-repository",
    revision: 0,
    enabled: true,
    name: "Project login",
    settings: { method: "https", username: "fixture@example.test" },
    credentials: { token: "fixture pass" },
  });
  const option = (await service.catalog(admin, "project-a")).connectors.find((item) => item.id === login.id);
  assert.equal(option.needsRepository, true);
  assert.equal(option.repository, "");
  await assert.rejects(
    service.start(admin, "project-a", {
      id: randomUUID(),
      connectorId: login.id,
      access: "read",
      repository: "https://unapproved.invalid/team/example.git",
    }),
    { code: "gitEndpoint" },
  );
  await connectors.registry.remove(admin, login.id, login.revision);
  async function wait(project, id) {
    for (let i = 0; i < 100; i++) {
      const job = await service.status(admin, project, id);
      if (["complete", "failed"].includes(job.status)) return job;
      await Bun.sleep(100);
    }
    throw Error("Checkout did not settle");
  }
  const first = { id: randomUUID(), connectorId: ids[0], access: "read" };
  await service.start(admin, "project-a", first);
  const job1 = await wait("project-a", first.id);
  assert.equal(job1.status, "complete", JSON.stringify(job1));
  assert.equal(job1.binding.relativePath, "code/one");
  assert.equal(job1.binding.projectId, "project-a");
  assert.equal(await readFile(join(job1.binding.workspace, "README.md"), "utf8"), "one\n");
  const second = {
    id: randomUUID(),
    connectorId: ids[0],
    repository: "ssh://git@127.0.0.1:" + port + "/team/two.git",
    access: "read-write",
  };
  const ops = remoteOperations;
  await assert.rejects(
    service.start(admin, "project-a", {
      ...first,
      id: randomUUID(),
      repository: second.repository.replace("/team/", "/other/"),
    }),
    { code: "gitScope" },
  );
  await assert.rejects(
    service.start(admin, "project-a", {
      ...first,
      id: randomUUID(),
      connectorId: ids[1],
      repository: second.repository.replace("two.git", "one.git"),
    }),
    { code: "gitScope" },
  );
  assert.equal(ops, remoteOperations);
  if (shared) {
    await assert.rejects(service.start(admin, "project-a", second), { code: "forbidden" });
    second.access = "read";
    assert.equal(job1.binding.checkoutOnly, true);
    assert.equal((await service.catalog(admin, "project-a")).checkoutOnly, true);
    await assert.rejects(stat(join(job1.binding.workspace, ".git/panda-connector.conf")), { code: "ENOENT" });
    assert.doesNotMatch(
      await readFile(join(job1.binding.workspace, ".git/config"), "utf8"),
      /sshCommand|insteadOf|panda-connector|PRIVATE KEY/i,
    );
  }
  await service.start(admin, "project-a", second);
  const job2 = await wait("project-a", second.id);
  assert.equal(job2.status, "complete", JSON.stringify(job2));
  assert.equal(job2.binding.relativePath, "code/two");
  assert.equal(job2.binding.connectorId, job1.binding.connectorId);
  assert.equal(await readFile(join(job2.binding.workspace, "README.md"), "utf8"), "two\n");
  assert.equal((await service.catalog(admin, "project-a")).checkouts.length, 2);
  assert.equal(await readFile(join(projectRoots.get("project-a"), "existing.txt"), "utf8"), "preserve");
  assert.equal((await service.start(admin, "project-a", first)).binding.id, job1.binding.id);
  await assert.rejects(service.start(admin, "project-a", { ...first, access: "read-write" }), {
    code: shared ? "forbidden" : "conflict",
  });
  await writeFile(join(job1.binding.workspace, "README.md"), "uncommitted changes\n");
  const reuse = { ...first, id: randomUUID() };
  await service.start(admin, "project-a", reuse);
  assert.equal((await wait("project-a", reuse.id)).binding.id, job1.binding.id);
  assert.equal(await readFile(join(job1.binding.workspace, "README.md"), "utf8"), "uncommitted changes\n");
  const dirty = { ...first, id: randomUUID(), operation: "pull" };
  await service.start(admin, "project-a", dirty);
  assert.equal((await wait("project-a", dirty.id)).error, "dirtyTree");
  const registration = { ...first, id: randomUUID(), operation: "register" };
  const initial = remoteOperations;
  await service.start(admin, "project-b", registration);
  assert.equal(remoteOperations, initial);
  assert.equal((await service.repositories(admin, "project-b")).repositories[0].local, "missing");
  await assert.rejects(service.start(admin, "project-b", { ...registration, id: randomUUID() }), { code: "conflict" });
  const another = { ...first, id: randomUUID(), operation: "download" };
  await service.start(admin, "project-b", another);
  const jobB = await wait("project-b", another.id);
  assert.equal(jobB.status, "complete", JSON.stringify(jobB));
  assert.notEqual(jobB.binding.workspace, job1.binding.workspace);
  const collision = { ...second, id: randomUUID(), directoryName: "one" };
  await assert.rejects(service.start(admin, "project-a", collision), { code: "conflict" });
  assert.equal(await readFile(join(job1.binding.workspace, "README.md"), "utf8"), "uncommitted changes\n");
  await assert.rejects(service.start(admin, "project-a", { ...first, id: randomUUID(), directoryName: "../escape" }), {
    code: "invalidInput",
  });
  await symlink(projectRoots.get("project-b"), join(projectRoots.get("project-link"), "code"));
  const link = { ...first, id: randomUUID() };
  await service.start(admin, "project-link", link);
  assert.equal((await wait("project-link", link.id)).status, "failed");
  await service.close();
  await feature.close();
  await start();
  const saved = (await service.repositories(admin, "project-b")).repositories[0];
  assert.equal(saved.local, "ready");
  assert.equal(saved.branch, "master");
  const seed = join(root, "seed-one");
  await writeFile(join(seed, "README.md"), "updated");
  await git(seed, "commit", "-am", "Update");
  await git(seed, "push", repositories.get("/team/one.git"), "master");
  const pull = { ...first, id: randomUUID(), operation: "pull" };
  await service.start(admin, "project-b", pull);
  const updated = await wait("project-b", pull.id);
  assert.equal(updated.status, "complete", JSON.stringify(updated));
  assert.equal(await readFile(join(jobB.binding.workspace, "README.md"), "utf8"), "updated");
  assert.equal((await service.repositories(admin, "project-b")).repositories.length, 1);
  assert.equal(await git(jobB.binding.workspace, "rev-parse", "origin/master"), await git(seed, "rev-parse", "HEAD"));
  await git(jobB.binding.workspace, "commit", "--allow-empty", "-m", "local");
  const localHead = await git(jobB.binding.workspace, "rev-parse", "HEAD");
  await git(seed, "commit", "--allow-empty", "-m", "remote");
  await git(seed, "push", repositories.get("/team/one.git"), "master");
  const diverged = { ...pull, id: randomUUID() };
  await service.start(admin, "project-b", diverged);
  assert.equal((await wait("project-b", diverged.id)).error, "branchConflict");
  assert.equal(await git(jobB.binding.workspace, "rev-parse", "HEAD"), localHead);
  await service.forgetRepository(admin, "project-b", saved.id);
  assert.equal((await service.repositories(admin, "project-b")).repositories.length, 0);
  assert.equal(await readFile(join(jobB.binding.workspace, "README.md"), "utf8"), "updated");
  if (shared) {
    const again = { ...first, id: randomUUID() };
    await service.start(admin, "project-a", again);
    assert.equal((await wait("project-a", again.id)).binding.id, job1.binding.id);
  } else {
    await git(job1.binding.workspace, "ls-remote", "origin");
    await git(job2.binding.workspace, "ls-remote", "origin");
    const original = projectRoots.get("project-a");
    projectRoots.set("project-a", join(root, "moved"));
    const before = remoteOperations;
    await assert.rejects(git(job1.binding.workspace, "ls-remote", "origin"));
    assert.equal(remoteOperations, before);
    projectRoots.set("project-a", original);
  }
  assert.deepEqual(await service.remove(admin, "project-a", job1.binding.id, job1.binding.revision), { removed: true });
  assert.equal(await readFile(join(job1.binding.workspace, "README.md"), "utf8"), "uncommitted changes\n");
  await assert.rejects(stat(join(job1.binding.workspace, ".git/panda-connector.conf")), { code: "ENOENT" });
  console.log(
    "Real project code checkout: two repositories per project, connector reuse across projects, no overwrites, scoped credentials, durable restart, detach preserving code.",
  );
} finally {
  await service?.close();
  await feature?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await store?.close();
  await rm(root, { recursive: true, force: true });
}
