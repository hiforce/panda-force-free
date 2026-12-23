import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { CredentialCipher } from "../../src/server/security/crypto/cipher.js";
import { SystemPluginCatalog } from "../../src/server/plugins/system-catalog.js";
import { installedConnectorTypes } from "../../src/server/system-connectors/type-catalog.js";
import { SystemConnectorRegistry } from "../../src/server/system-connectors/registry.js";
import type { ConnectorLocalizedText } from "../../src/shared/connectors/contracts.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const label = (value: string): ConnectorLocalizedText => ({
  en: value,
  "zh-CN": value,
  "zh-HK": value,
  "zh-TW": value,
});
const admin = { owner: "admin", administrator: true };
const member = { owner: "member", administrator: false };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "panda-system-connector-"));
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  cleanup.push(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  const cipher = new CredentialCipher({ load: async () => ({ id: "fixture", bytes: Buffer.alloc(32, 7) }) });
  const catalog = new SystemPluginCatalog([
    {
      schemaVersion: 1,
      category: "connector",
      typeId: "fixture",
      revision: 1,
      adapterId: "test",
      order: 0,
      data: {
        title: label("Fixture"),
        description: label("Fixture only"),
        fields: [
          { id: "endpoint", group: "settings", kind: "text", required: true, label: label("Endpoint") },
          { id: "token", group: "credentials", kind: "password", required: true, label: label("Token") },
        ],
      },
    },
  ]);
  let check: (value: string) => Promise<void> = async () => {};
  const types = installedConnectorTypes(
    new Map([
      [
        "test",
        () => ({
          normalizeSettings: (value) => ({ endpoint: value.endpoint.trim() }),
          normalizeCredentials: (_settings, value) => value,
          credentialScope: (settings) => settings.endpoint,
          test: async (_settings, credentials) => check(credentials.token),
        }),
      ],
    ]),
    catalog,
  );
  return {
    store,
    registry: new SystemConnectorRegistry(store, cipher, types),
    check: (value: typeof check) => {
      check = value;
    },
  };
}

test("connector instances encrypt credentials, fence revisions and never publish credentials", async () => {
  const f = await fixture(),
    id = randomUUID();
  const request = {
    id,
    typeId: "fixture",
    revision: 0,
    name: "Provider",
    enabled: true,
    settings: { endpoint: "fixture-a" },
    credentials: { token: "private-fixture-secret" },
  };
  await expect(f.registry.catalog(member)).rejects.toMatchObject({ code: "forbidden" });
  await expect(f.registry.save(member, request)).rejects.toMatchObject({ code: "forbidden" });
  const created = await f.registry.save(admin, request);
  expect(created.verification).toBe("unverified");
  expect(JSON.stringify(created)).not.toContain(request.credentials.token);
  expect(JSON.stringify(await f.registry.catalog(admin))).not.toContain(request.credentials.token);
  const stored = await f.store.read("system-connector:" + id);
  expect(stored?.data).not.toContain(request.credentials.token);
  expect(JSON.parse(stored!.data).credential.version).toBe(1);
  await expect(f.registry.resolveForUse(admin, id, "fixture")).rejects.toMatchObject({ code: "unverified" });
  f.check(async (token) => {
    expect(token).toBe(request.credentials.token);
  });
  const verified = await f.registry.test(admin, id, created.revision);
  expect(verified.verification).toBe("verified");
  expect((await f.registry.resolveForUse(admin, id, "fixture")).credentials.token).toBe(request.credentials.token);
  await expect(f.registry.resolveForUse(member, id, "fixture")).rejects.toMatchObject({ code: "forbidden" });
  await expect(f.registry.save(admin, { ...request, revision: created.revision })).rejects.toMatchObject({
    code: "conflict",
  });
  const { credentials: _credentials, ...withoutKey } = request;
  await expect(
    f.registry.save(admin, { ...withoutKey, revision: verified.revision, settings: { endpoint: "different" } }),
  ).rejects.toMatchObject({ code: "credentialRequired" });
  const renamed = await f.registry.save(admin, { ...withoutKey, revision: verified.revision, name: "Renamed" });
  expect(renamed.verification).toBe("verified");
  const disabled = await f.registry.setEnabled(admin, id, renamed.revision, false);
  await expect(f.registry.resolveForUse(admin, id, "fixture")).rejects.toMatchObject({ code: "disabled" });
  const enabled = await f.registry.setEnabled(admin, id, disabled.revision, true);
  const rotated = await f.registry.save(admin, {
    ...request,
    revision: enabled.revision,
    credentials: { token: "replacement" },
  });
  await expect(f.registry.resolveForUse(admin, id, "fixture")).rejects.toMatchObject({ code: "unverified" });
  f.check(async () => {
    throw new Error("provider leaked private data");
  });
  const failed = await f.registry.test(admin, id, rotated.revision);
  expect(failed.verification).toBe("failed");
  expect(JSON.stringify(failed)).not.toContain("provider leaked");
  await f.registry.remove(admin, id, failed.revision);
  await expect(f.registry.resolveForUse(admin, id, "fixture")).rejects.toMatchObject({ code: "notFound" });
});

test("a delayed connector test cannot overwrite a credential rotation", async () => {
  const f = await fixture(),
    id = randomUUID();
  const request = {
    id,
    typeId: "fixture",
    revision: 0,
    name: "Provider",
    enabled: true,
    settings: { endpoint: "fixture" },
    credentials: { token: "old" },
  };
  const created = await f.registry.save(admin, request);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  f.check(async () => {
    started.resolve();
    await release.promise;
  });
  const pending = f.registry.test(admin, id, created.revision);
  await started.promise;
  await f.registry.save(admin, { ...request, revision: created.revision, credentials: { token: "new" } });
  release.resolve();
  await expect(pending).rejects.toMatchObject({ code: "conflict" });
  expect((await f.registry.catalog(admin)).connections[0]?.verification).toBe("unverified");
});

test("installed Git and model connector types validate approved endpoints and never auto-trust a changed SSH fingerprint", async () => {
  const { generateKeyPairSync, createHash } = await import("node:crypto");
  const { parseGitEndpoint, GitEndpointPolicy, trustedHostKey } =
    await import("../../src/server/system-connectors/git-settings.js");
  const { gitConnectorAdapter } = await import("../../src/server/system-connectors/git-adapter.js");
  const { modelConnectorAdapter } = await import("../../src/server/system-connectors/model-adapter.js");
  const key = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
  const sshField = (value: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(value.length);
    return Buffer.concat([size, value]);
  };
  const bytes = Buffer.concat([sshField(Buffer.from("ssh-ed25519")), sshField(Buffer.from(key.x!, "base64url"))]);
  const hostKey = "ssh-ed25519 " + bytes.toString("base64");
  const fingerprint = "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, "");
  expect(trustedHostKey(hostKey, fingerprint)).toEqual({ hostKey, fingerprint });
  expect(() => trustedHostKey(hostKey, "SHA256:" + "A".repeat(43))).toThrow("hostKeyMismatch");
  expect(parseGitEndpoint("git@github.com:owner/repo.git")).toMatchObject({
    method: "ssh",
    host: "github.com",
    path: "owner/repo.git",
    port: 22,
  });
  expect(parseGitEndpoint("https://github.com/owner/repo.git")).toMatchObject({ method: "https", port: 443 });
  for (const url of [
    "file:///etc/passwd",
    "ext::unexpected",
    "https://user:secret@github.com/repo",
    "https://github.com/a/../repo",
    "git@github.com:../repo",
    "https://github.com/a%2frepo",
    "https://github.com/repo?token=x",
  ]) {
    expect(() => parseGitEndpoint(url)).toThrow("invalidInput");
  }
  const policy = new GitEndpointPolicy({});
  expect(() => policy.allows(parseGitEndpoint("https://unapproved.invalid/repo.git"))).toThrow("gitEndpoint");
  expect(() =>
    gitConnectorAdapter({}).normalizeSettings({
      repository: "git@github.com:owner/repo.git",
      method: "ssh",
      hostKey,
      fingerprint: "SHA256:" + "A".repeat(43),
    }),
  ).toThrow("hostKeyMismatch");
  const installed = installedConnectorTypes(
    new Map([
      ["git-repository", () => gitConnectorAdapter({})],
      ["model-provider", () => modelConnectorAdapter({})],
    ]),
  );
  expect(installed.map(({ view }) => view.id)).toEqual(["git-repository", "model-provider"]);
  expect(installed[0]?.view.fields.find(({ id }) => id === "privateKey")?.group).toBe("credentials");
});

test("Git HTTPS verification keeps tokens out of arguments and environment values and removes private files", async () => {
  const { gitConnectorAdapter } = await import("../../src/server/system-connectors/git-adapter.js");
  const { readFile, stat } = await import("node:fs/promises");
  let privateDirectory = "";
  const adapter = gitConnectorAdapter({}, async (invocation) => {
    privateDirectory = invocation.directory;
    expect(invocation.repository).toBe("https://github.com/owner/repo.git");
    expect(JSON.stringify(invocation.env)).not.toContain("fixture-token");
    expect(await readFile(invocation.env.PANDA_GIT_TOKEN_FILE!, "utf8")).toBe("fixture-token");
    expect((await stat(invocation.env.PANDA_GIT_TOKEN_FILE!)).mode & 0o777).toBe(0o600);
    expect((await stat(privateDirectory)).mode & 0o777).toBe(0o700);
    expect(invocation.env.GIT_ALLOW_PROTOCOL).toBe("https");
    expect(invocation.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
  });
  const settings = adapter.normalizeSettings({
    repository: "https://github.com/owner/repo.git",
    method: "https",
    username: "git",
  });
  const credential = adapter.normalizeCredentials(settings, { token: "fixture-token" });
  await adapter.test(settings, credential, AbortSignal.timeout(1000));
  expect(privateDirectory).toBeTruthy();
  await expect(stat(privateDirectory)).rejects.toMatchObject({ code: "ENOENT" });
});

test("model connector validates model and endpoint, using only an approved authenticated non-redirecting request", async () => {
  const { modelConnectorAdapter } = await import("../../src/server/system-connectors/model-adapter.js");
  const endpoint = "http://127.0.0.1:18180/v1";
  let calls = 0;
  const adapter = modelConnectorAdapter({ PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([endpoint]) }, (async (
    url,
    init,
  ) => {
    calls++;
    expect(url).toBe(endpoint + "/models");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-api-key");
    expect(init?.redirect).toBe("error");
    return Response.json({ data: [{ id: "fixture-model" }] });
  }) as typeof fetch);
  expect(() =>
    adapter.normalizeSettings({
      baseUrl: "https://unapproved.invalid/v1",
      protocol: "responses",
      model: "fixture-model",
    }),
  ).toThrow("forbidden");
  const settings = adapter.normalizeSettings({
    baseUrl: endpoint + "/",
    protocol: "chat-completions",
    model: "fixture-model",
  });
  const credential = adapter.normalizeCredentials(settings, { apiKey: "fixture-api-key" });
  await adapter.test(settings, credential, AbortSignal.timeout(1000));
  expect(calls).toBe(1);
  await expect(
    adapter.test({ ...settings, model: "not-found" }, credential, AbortSignal.timeout(1000)),
  ).rejects.toThrow("verificationFailed");
});

test("SSH identity discovery observes an approved listener but never authenticates or grants trust", async () => {
  const { generateKeyPairSync, createHash } = await import("node:crypto");
  const { Server, utils } = await import("ssh2");
  const { observeGitHostKey } = await import("../../src/server/system-connectors/git-host-key.js");
  const { GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.js");
  const material = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    format: "pem",
    type: "pkcs1",
  });
  const parsed = utils.parseKey(material);
  if (parsed instanceof Error || Array.isArray(parsed)) throw Error("Fixture key failed");
  const bytes = parsed.getPublicSSH();
  const pressed = { auth: 0 };
  const server = new Server({ hostKeys: [material] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (attempt) => {
      pressed.auth++;
      attempt.reject();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const port = (server.address() as { port: number }).port;
    const policy = new GitEndpointPolicy({
      PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: JSON.stringify(["127.0.0.1:" + port]),
    });
    const repository = "ssh://git@127.0.0.1:" + port + "/fixture.git";
    await expect(observeGitHostKey(policy, repository, AbortSignal.timeout(5000))).resolves.toEqual({
      hostKey: "ssh-rsa " + bytes.toString("base64"),
      fingerprint: "SHA256:" + createHash("sha256").update(bytes).digest("base64").replace(/=+$/, ""),
    });
    expect(pressed.auth).toBe(0);
    expect(() => observeGitHostKey(policy, "git@unapproved.invalid:fixture.git", AbortSignal.timeout(2000))).toThrow(
      "gitEndpoint",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Git credentials accept email logins and authorize only explicitly selected sibling repositories", async () => {
  const { gitSettings, gitTarget, GitEndpointPolicy } =
    await import("../../src/server/system-connectors/git-settings.js");
  const policy = new GitEndpointPolicy({});
  const base = "https://e.coding.net/team/project/";
  const input = { method: "https", username: "git.user+test@example.com", repository: base + "one.git" };
  const one = gitSettings(policy, input);
  expect(one.username).toBe(input.username);
  expect(() => gitTarget(one, base + "two.git")).toThrow("gitScope");
  const group = gitSettings(policy, { ...input, repositoryScope: "group" });
  expect(gitTarget(group, base + "two.git")).toEqual({ ...group, repository: base + "two.git" });
  for (const target of [
    "https://e.coding.net/team/project-other/repo.git",
    "https://github.com/team/project/two.git",
    "https://e.coding.net:8443/team/project/two.git",
    "git@e.coding.net:team/project/two.git",
    base + "nested/two.git",
    base + "../two.git",
    base + "%2e%2e",
    base + "two.git?query",
    base + "two.git#fragment",
    base + "two\\repo.git",
  ]) {
    expect(() => gitTarget(group, target)).toThrow();
  }
  for (const username of ["user:foo", "a@@b", "user\nname", "  ", "a@"])
    expect(() => gitSettings(policy, { ...input, username })).toThrow("gitUsername");
  expect(() =>
    gitSettings(policy, { ...input, repository: "https://github.com/one.git", repositoryScope: "group" }),
  ).toThrow("gitScope");
});

test("Git logins defer approved HTTPS repository selection to projects and accept passwords", async () => {
  const { gitTarget, gitSettings, gitCredentials, GitEndpointPolicy } =
    await import("../../src/server/system-connectors/git-settings.js");
  const policy = new GitEndpointPolicy({});
  const input = { method: "https", username: "git.user@example.test" };
  const settings = gitSettings(policy, input);
  expect(gitCredentials(settings, { token: "fixture pass!" })).toEqual({ token: "fixture pass!" });
  expect(() => gitCredentials(settings, { token: "fixture\npass" })).toThrow("gitToken");
  for (const url of ["https://e.coding.net/team/project/one.git", "https://github.com/team/two.git"])
    expect(gitTarget(settings, url).repository).toBe(url);
  for (const bad of [
    "https://e.coding.net",

    "https://e.coding.net@github.com/one.git",
    "git@e.coding.net:a.git",
    "https://e.coding.net/../one.git",
  ])
    expect(() => gitTarget(settings, bad)).toThrow();
});

test("Only administrators can create and reuse the stable Git container identity", async () => {
  const { store } = await fixture();
  const { gitConnectorAdapter } = await import("../../src/server/system-connectors/git-adapter.js");
  const { containerKeyId } = await import("../../src/server/system-connectors/container-key.js");
  const cipher = new CredentialCipher({ load: async () => ({ id: "test-key", bytes: Buffer.alloc(32, 3) }) });
  const { modelConnectorAdapter } = await import("../../src/server/system-connectors/model-adapter.js");
  const types = installedConnectorTypes(
    new Map([
      ["git-repository", () => gitConnectorAdapter({})],
      ["model-provider", () => modelConnectorAdapter({})],
    ]),
  );
  const registry = new SystemConnectorRegistry(store, cipher, types);
  await expect(registry.gitPublicKey(member, true)).rejects.toThrow("forbidden");
  expect(await registry.gitPublicKey(admin)).toBeNull();
  const offline = await mkdtemp(join(tmpdir(), "git-agent-offline-"));
  try {
    const configured = new SystemConnectorRegistry(store, cipher, types, offline);
    await expect(configured.gitPublicKey(admin)).rejects.toThrow("unavailable");
    await expect(configured.gitPublicKey(admin, true)).rejects.toThrow("unavailable");
    expect(await registry.gitPublicKey(admin)).toBeNull();
  } finally {
    await rm(offline, { recursive: true, force: true });
  }
  const results = await Promise.all(Array.from({ length: 5 }, () => registry.gitPublicKey(admin, true)));
  const key = results[0]!;
  expect(results.every((k) => k?.publicKey === key.publicKey)).toBe(true);
  expect(key.publicKey).toMatch(/^ssh-ed25519 /);
  expect(Object.keys(key).sort()).toEqual(["fingerprint", "publicKey"]);
  expect((await store.read(containerKeyId))!.data).not.toContain("PRIVATE KEY");
  const reopened = new SystemConnectorRegistry(store, cipher, types);
  expect(await reopened.gitPublicKey(admin)).toEqual(key);
  const input = {
    id: randomUUID(),
    typeId: "git-repository",
    revision: 0,
    enabled: true,
    name: "fixture",
    containerKeyFingerprint: key.fingerprint,
    settings: {
      repository: "git@github.com:owner/fixture.git",
      method: "ssh",
      hostKey: key.publicKey,
      fingerprint: key.fingerprint,
    },
  };
  await expect(registry.save(member, input)).rejects.toThrow("forbidden");
  await expect(registry.save(admin, { ...input, credentials: { privateKey: "x" } })).rejects.toThrow("invalidInput");
  await expect(registry.save(admin, { ...input, containerKeyFingerprint: "wrong" })).rejects.toThrow(
    "credentialRequired",
  );
  await expect(registry.save(admin, { ...input, settings: { method: "https", username: "git" } })).rejects.toThrow(
    "invalidInput",
  );
  const saved = await registry.save(admin, input);
  expect(saved.containerKeyFingerprint).toBe(key.fingerprint);
  expect(saved.verification).toBe("unverified");
  expect(JSON.stringify((await registry.catalog(admin)).connections)).not.toContain("privateKey");
});

test("Git access policy enforces ports, private address approval and immediate revocation across instances", async () => {
  const { store } = await fixture();
  const { GitAccessStore } = await import("../../src/server/system-connectors/git-access.js");
  const { parseGitEndpoint, GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.js");
  const target = parseGitEndpoint("ssh://git@git.example.org:2222/org/code.git");
  let ips = ["93.184.216.34"];
  const reader = new GitAccessStore(store, [], false, async () => ips, { KUBERNETES_SERVICE_HOST: "178.111.1.1" });
  const writer = new GitEndpointPolicy({}, store).access!;
  const initial = await writer.read();
  expect(initial.mode).toBe("public");
  expect(await reader.address(target)).toBe(ips[0]);
  ips.push("10.2.3.4");
  await expect(reader.address(target)).rejects.toThrow("gitEndpoint");
  ips = ["10.2.3.4"];
  const strict = await writer.save({ ...initial, mode: "strict", trusted: ["git.example.org:2222"] });
  await expect(writer.save(initial)).rejects.toThrow("conflict");
  expect(await reader.address(target)).toBe(ips[0]);
  await expect(reader.address({ ...target, port: 22 })).rejects.toThrow("gitEndpoint");
  const revoked = await writer.save({ ...strict, mode: "public", ports: [443], trusted: [] });
  await expect(reader.address(target)).rejects.toThrow("gitEndpoint");
  ips = ["93.184.216.34"];
  await expect(reader.address(target)).rejects.toThrow("gitEndpoint");
  expect(await reader.address({ ...target, port: 443 })).toBe(ips[0]);
  const open = await writer.save({ ...revoked, mode: "private", ports: [] });
  ips = ["192.168.10.1"];
  expect(await reader.address(target)).toBe(ips[0]);
  for (const ip of [
    "127.0.0.1",
    "0.0.0.0",
    "169.254.169.254",
    "178.111.1.1",
    "::1",
    "fc00::1",
    "fd00:ec2::254",
    "::ffff:127.0.0.1",
    "168.63.129.16",
  ]) {
    ips = [ip];
    if (ip === "fc00::1") expect(await reader.address(target)).toBe(ip);
    else await expect(reader.address(target)).rejects.toThrow("gitEndpoint");
  }
  for (const entry of ["*", "a:0", "a:65536", "https://bad:22", "foo..bar:80"])
    await expect(writer.save({ ...open, trusted: [entry] })).rejects.toThrow("invalidInput");
  const locked = new GitEndpointPolicy({ PANDA_FORCE_GIT_CONNECTOR_ENDPOINTS: '["github.com:22"]' }, store);
  expect((await locked.access!.read()).managed).toBe(true);
  await expect(locked.access!.save(initial)).rejects.toThrow("forbidden");
  await expect(locked.destination(target)).rejects.toThrow("gitEndpoint");
});

test("Git transports pin validated destinations and retain SSH trust settings", async () => {
  const { store } = await fixture();
  const { GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.js");
  const { withGitCredential } = await import("../../src/server/system-connectors/git-adapter.js");
  const policy = new GitEndpointPolicy({}, store);
  const repository = "ssh://git@93.184.216.34:2222/org/demo.git";
  await withGitCredential(policy, { repository, hostKey: "fixture" }, { privateKey: "fixture" }, async ({ env }) => {
    expect(env.GIT_SSH_COMMAND).toContain("HostName=93.184.216.34");
    expect(env.GIT_SSH_COMMAND).toContain("StrictHostKeyChecking=yes");
    expect(env.GIT_SSH_COMMAND).toContain("2222");
  });
  await withGitCredential(
    policy,
    { repository: "https://93.184.216.34/org/demo.git", username: "git" },
    { token: "fixture" },
    async ({ env }) => {
      expect(env.GIT_CONFIG_KEY_0).toBe("http.curloptResolve");
      expect(env.GIT_CONFIG_VALUE_0).toBe("93.184.216.34:443:93.184.216.34");
    },
  );
});

test("Git signing leases share no mutable host list and close on success or error", async () => {
  const { createServer } = await import("node:net");
  const { withGitCredential } = await import("../../src/server/system-connectors/git-adapter.js");
  const { GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.js");
  const { openGitSigningLease } = await import("../../src/server/system-connectors/git-signing.js");
  const dir = await mkdtemp(join(tmpdir(), "pf-sign-"));
  const socket = join(dir, "sign.sock");
  const a = randomUUID(),
    b = "local-ssh:" + "a".repeat(64) + ":" + randomUUID(),
    denied = randomUUID();
  const requests: string[] = [];
  let closed = 0;
  const server = createServer((client) => {
    client.on("error", () => {});
    client.on("close", () => {
      closed++;
    });
    client.once("data", (chunk) => {
      const line = chunk.toString();
      requests.push(line);
      if (line === a + "\n") client.write("lease-abc123\n");
      else if (line === b + "\n") client.write("lease-xyz456\n");
      else client.end("../agent.sock\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    const policy = new GitEndpointPolicy({});
    const run = (id: string) =>
      withGitCredential(
        policy,
        { repository: "git@github.com:org/demo.git", hostKey: "fixture" },
        { agentSocket: socket, agentPublicKey: "fixture", signingConnector: id },
        async ({ env }) => {
          expect(env.SSH_AUTH_SOCK).toBe(join(dir, id === a ? "lease-abc123" : "lease-xyz456", "agent.sock"));
          expect(env.GIT_SSH_COMMAND).toContain("StrictHostKeyChecking=yes");
          if (id === b) throw Error("cancelled");
          return true;
        },
      );
    await Promise.all([expect(run(a)).resolves.toBe(true), expect(run(b)).rejects.toThrow("cancelled")]);
    await expect(openGitSigningLease(socket, denied)).rejects.toThrow("unavailable");
    expect(requests.sort()).toEqual([a + "\n", b + "\n", denied + "\n"].sort());
    for (let i = 0; i < 30 && closed < 3; i++) await Bun.sleep(10);
    expect(closed).toBe(3);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("project registrations pin the installation key without adding connector records", async () => {
  const { store } = await fixture();
  const { gitConnectorAdapter } = await import("../../src/server/system-connectors/git-adapter.js");
  const { modelConnectorAdapter } = await import("../../src/server/system-connectors/model-adapter.js");
  const { GitWorkspaceBindings } = await import("../../src/server/system-connectors/git-workspace-bindings.js");
  const { ProjectGitCheckouts } = await import("../../src/server/system-connectors/project-git-checkouts.js");
  const { GitEndpointPolicy } = await import("../../src/server/system-connectors/git-settings.js");
  const cipher = new CredentialCipher({ load: async () => ({ id: "fixture", bytes: Buffer.alloc(32, 7) }) });
  const types = installedConnectorTypes(
    new Map([
      ["git-repository", () => gitConnectorAdapter({})],
      ["model-provider", () => modelConnectorAdapter({})],
    ]),
  );
  const registry = new SystemConnectorRegistry(store, cipher, types);
  const bindings = new GitWorkspaceBindings(
    store,
    cipher,
    registry,
    () => true,
    () => [],
  );
  const git = new ProjectGitCheckouts(
    store,
    registry,
    bindings,
    () => "checkout-only",
    async () => undefined,
    () => true,
    new GitEndpointPolicy({}),
  );
  const key = (await registry.gitPublicKey(admin, true))!;
  const localKey = { identityPin: key.fingerprint, fingerprint: key.fingerprint, hostKey: key.publicKey };
  const input = {
    id: randomUUID(),
    connectorId: "container-ssh",
    repository: "git@github.com:org/first.git",
    access: "read",
    operation: "register",
    localKey,
  };
  await expect(git.start(member, "a", input)).rejects.toThrow("forbidden");
  await expect(git.start(admin, "a", { ...input, localKey: { ...localKey, identityPin: "changed" } })).rejects.toThrow(
    "credentialRequired",
  );
  await expect(
    git.start(admin, "a", { ...input, localKey: { ...localKey, fingerprint: "changed" } }),
  ).rejects.toThrow();
  const first = await git.start(admin, "a", input);
  expect(await git.start(admin, "a", input)).toEqual(first);
  const second = await git.start(admin, "a", {
    ...input,
    id: randomUUID(),
    repository: "git@github.com:org/second.git",
  });
  expect(first.connectorId).not.toBe(second.connectorId);
  expect((await registry.catalog(admin)).connections).toHaveLength(0);
  const catalog = await git.repositories(admin, "a");
  expect(catalog.repositories).toHaveLength(2);
  expect(JSON.stringify(catalog)).not.toContain(key.publicKey);
  const read = (id: string) => registry.resolveByCapability(admin, id, "project-git-checkout");
  expect((await read(first.connectorId)).configuration.settings.repository).toBe(input.repository);
  await expect(
    git.start(admin, "b", {
      ...input,
      id: randomUUID(),
      connectorId: first.connectorId,
      operation: "download",
      localKey: undefined,
    }),
  ).rejects.toThrow("forbidden");
  await git.forgetRepository(admin, "a", input.id);
  await expect(read(first.connectorId)).rejects.toThrow("notFound");
  expect((await read(second.connectorId)).configuration.containerKeyFingerprint).toBe(key.fingerprint);
});
