import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Server, utils } from "ssh2";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.ts";
import { inspectGitWorkspace } from "../../src/server/system-connectors/git-workspace-config.ts";
import { createGitWorkspaceFeature } from "../../src/server/system-connectors/git-workspace-feature.ts";

const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "panda-git-workspace-"));
const admin = { owner: "fixture", administrator: true };
const env = {
  PATH: process.env.PATH,
  HOME: root,
  LC_ALL: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
  GIT_TERMINAL_PROMPT: "0",
};
async function git(cwd, ...args) {
  return (await run("git", args, { cwd, env, timeout: 20000, maxBuffer: 1024 * 1024 })).stdout.trim();
}
const bare = join(root, "fixture.git"),
  seed = join(root, "seed"),
  checkout = join(root, "checkout");
let feature, ssh, store;
const makeKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs1" });
const host = makeKey();
let credential = makeKey();
const publicOf = (key) => utils.parseKey(key).getPublicSSH();
const hostBytes = publicOf(host);
const fingerprint = "SHA256:" + createHash("sha256").update(hostBytes).digest("base64").replace(/=+$/, "");
let sessions = 0,
  pushes = 0;
try {
  await git(root, "init", "--bare", "--initial-branch=master", bare);
  await git(root, "init", "--initial-branch=master", seed);
  await writeFile(join(seed, "hello.txt"), "initial\n");
  await git(seed, "add", "hello.txt");
  await git(seed, "commit", "-m", "Initial");
  await git(seed, "push", bare, "master");
  await git(root, "clone", bare, checkout);
  ssh = new Server({ hostKeys: [host] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      const key = utils.parseKey(credential);
      if (
        ctx.username === "git" &&
        ctx.method === "publickey" &&
        ctx.key.data.equals(key.getPublicSSH()) &&
        (!ctx.signature || key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)
      )
        ctx.accept();
      else ctx.reject();
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        const session = accept();
        session.on("exec", (accept, reject, info) => {
          const match = /^(git-upload-pack|git-receive-pack) '\/fixture\.git'$/.exec(info.command);
          if (!match) return reject();
          sessions++;
          if (match[1] === "git-receive-pack") pushes++;
          const channel = accept();
          const child = spawn("git", [match[1].slice(4), bare], { env, stdio: ["pipe", "pipe", "pipe"] });
          child.on("error", () => {
            channel.exit(1);
            channel.end();
          });
          channel.on("error", () => child.kill());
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
    ssh.once("error", reject);
    ssh.listen(0, "127.0.0.1", done);
  });
  const sshPort = ssh.address().port;
  const repository = "ssh://git@127.0.0.1:" + sshPort + "/fixture.git";
  await git(checkout, "remote", "set-url", "origin", repository);
  // The binding include must override and later restore the existing local configuration.
  await git(checkout, "config", "core.sshCommand", "false");
  const original = await readFile(join(checkout, ".git/config"), "utf8");
  const environment = {
    PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + sshPort]),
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
  const input = {
    id: randomUUID(),
    typeId: "git-repository",
    name: "Fixture SSH",
    enabled: true,
    revision: 0,
    settings: { method: "ssh", repository, hostKey: "ssh-rsa " + hostBytes.toString("base64"), fingerprint },
    credentials: { privateKey: credential },
  };
  const created = await connectors.registry.save(admin, input);
  const verified = await connectors.registry.test(admin, input.id, created.revision);
  assert.equal(verified.verification, "verified", "Real OpenSSH connection test");
  const start = () =>
    createGitWorkspaceFeature({
      metadata: store,
      cipher: connectors.cipher,
      registry: connectors.registry,
      allows: (path) => path === checkout,
      env: environment,
    });
  feature = await start();
  assert(feature.available);
  assert.equal((await feature.bindings.inspect(admin, checkout)).repository, repository);
  await assert.rejects(feature.bindings.inspect(admin, seed), { code: "forbidden" });
  await assert.rejects(
    feature.bindings.bind(
      { ...admin, administrator: false },
      { connectorId: input.id, workspace: checkout, access: "read" },
    ),
    { code: "forbidden" },
  );
  const bound = await feature.bindings.bind(admin, { connectorId: input.id, workspace: checkout, access: "read" });
  assert.equal(bound.revision, 1);
  const managed = await readFile(join(checkout, ".git/panda-connector.conf"), "utf8");
  assert(!managed.includes(credential));
  assert.equal((await stat(join(checkout, ".git/panda-connector.conf"))).mode & 0o777, 0o600);
  assert(!JSON.stringify(bound).includes("token"));
  const priorSessions = sessions;
  await assert.rejects(git(checkout, "ls-remote", "ssh://git@127.0.0.1:" + sshPort + "/other.git"));
  assert.equal(sessions, priorSessions);
  const linked = join(root, "linked-checkout");
  await mkdir(linked);
  await symlink(join(checkout, ".git"), join(linked, ".git"));
  await assert.rejects(
    inspectGitWorkspace(linked, () => true),
    { code: "workspaceUnavailable" },
  );

  const nextCommit = async (text) => {
    await writeFile(join(seed, "hello.txt"), text);
    await git(seed, "add", "hello.txt");
    await git(seed, "commit", "-m", text.trim());
    await git(seed, "push", bare, "master");
  };
  await nextCommit("updated\n");
  await git(checkout, "pull", "--ff-only");
  assert.equal(await readFile(join(checkout, "hello.txt"), "utf8"), "updated\n");
  await assert.rejects(git(checkout, "push", "origin", "master"));
  assert.equal(pushes, 0, "read-only binding cannot reach receive-pack");
  const disabled = await connectors.registry.setEnabled(admin, input.id, verified.revision, false);
  const before = sessions;
  await assert.rejects(git(checkout, "ls-remote", "origin"));
  assert.equal(sessions, before);
  const enabled = await connectors.registry.setEnabled(admin, input.id, disabled.revision, true);
  credential = makeKey();
  const rotated = await connectors.registry.save(admin, {
    ...input,
    revision: enabled.revision,
    credentials: { privateKey: credential },
  });
  await assert.rejects(git(checkout, "ls-remote", "origin"));
  const retested = await connectors.registry.test(admin, input.id, rotated.revision);
  assert.equal(retested.verification, "verified");
  await feature.close();
  feature = await start();
  await nextCommit("restart and rotation\n");
  await git(checkout, "pull", "--ff-only");
  assert.equal(await readFile(join(checkout, "hello.txt"), "utf8"), "restart and rotation\n");
  assert.deepEqual(await feature.bindings.remove(admin, bound.id, bound.revision), { removed: true });
  assert.equal(await git(checkout, "config", "--get", "core.sshCommand"), "false");
  assert.equal(await readFile(join(checkout, ".git/config"), "utf8"), original);
  // Explicit write permission permits Git's receive-pack, not a general SSH command.
  const writable = await feature.bindings.bind(admin, {
    connectorId: input.id,
    workspace: checkout,
    access: "read-write",
  });
  await assert.rejects(feature.bindings.remove(admin, bound.id, bound.revision), { code: "conflict" });
  assert(writable.revision > bound.revision);
  await writeFile(join(checkout, "local.txt"), "local commit\n");
  await git(checkout, "add", "local.txt");
  await git(checkout, "commit", "-m", "Local commit");
  await git(checkout, "push", "origin", "master");
  assert.equal(pushes, 1);
  assert.equal(await git(bare, "show", "master:local.txt"), "local commit");
  await git(checkout, "remote", "set-url", "origin", "ssh://git@127.0.0.1:" + sshPort + "/another.git");
  const after = sessions;
  await assert.rejects(git(checkout, "ls-remote", "origin"));
  assert.equal(sessions, after);
  assert.deepEqual(await feature.bindings.remove(admin, writable.id, writable.revision), { removed: true });
  console.log(
    "Real Git SSH pull, push scope, revocation, rotation, restart, origin mismatch and configuration restoration passed.",
  );
} finally {
  await feature?.close();
  if (ssh) await new Promise((resolve) => ssh.close(resolve));
  await store?.close();
  await rm(root, { recursive: true, force: true });
}
