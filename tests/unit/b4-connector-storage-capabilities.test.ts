import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { originalStorageHtml } from "../../src/client/original-storage/view.js";
import {
  connectionSupportsCapability,
  formatStorageProviderLabel,
  isRegistrableStorageProvider,
  resolveStorageBrowserPresentation,
  resolveStorageProviderIcon,
} from "../../src/client/storage-connections/providers.js";
import { listStorageConnections } from "../../src/client/storage-connections/request.js";
import { localConnector } from "../../src/server/connections/adapters/local-connector.js";
import { LocalTargets } from "../../src/server/connections/adapters/local-targets.js";
import { sftpConnector } from "../../src/server/connections/adapters/sftp-connector.js";
import { SftpHostTrust } from "../../src/server/connections/adapters/sftp-trust.js";
import { CredentialRepository } from "../../src/server/connections/credentials/repository.js";
import { ConnectionRegistry } from "../../src/server/connections/registry.js";
import { ConnectionRepository } from "../../src/server/connections/repository.js";
import { ConnectionService } from "../../src/server/connections/service.js";
import {
  createRemoteSiteDeliveryFactory,
  siteDeliveryAdapters,
} from "../../src/server/delivery/integration/site-adapters.js";
import { PublicationRepository } from "../../src/server/delivery/repository.js";
import { PublicationService } from "../../src/server/delivery/service.js";
import { HarnessModelConnections } from "../../src/server/harness/model-connections.js";
import { openModelGateway } from "../../src/server/harness/model-gateway.js";
import { HarnessRegistry } from "../../src/server/harness/registry.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { storageBrowserRoutes } from "../../src/server/object-storage/browser-routes.js";
import { createOriginalStorageFeature } from "../../src/server/object-storage/feature.js";
import { GoogleStorageConsent } from "../../src/server/object-storage/google-consent.js";
import {
  parseRegistrationFields,
  enforceBrowserSessionCapabilities,
  type StorageProtocolAdapter,
} from "../../src/server/object-storage/protocol-adapters.js";
import { installedStorageTypes } from "../../src/server/plugins/storage-types.js";
import {
  SystemPluginCatalog,
  systemPluginCatalog,
  type SystemPluginDefinition,
} from "../../src/server/plugins/system-catalog.js";
import { CredentialCipher } from "../../src/server/security/crypto/cipher.js";
import { gitConnectorAdapter } from "../../src/server/system-connectors/git-adapter.js";
import { GitEndpointPolicy } from "../../src/server/system-connectors/git-settings.js";
import { GitWorkspaceBindings } from "../../src/server/system-connectors/git-workspace-bindings.js";
import { modelConnectorAdapter } from "../../src/server/system-connectors/model-adapter.js";
import { ProjectGitCheckouts } from "../../src/server/system-connectors/project-git-checkouts.js";
import { SystemConnectorRegistry } from "../../src/server/system-connectors/registry.js";
import { installedConnectorTypes } from "../../src/server/system-connectors/type-catalog.js";
import type { ConnectorLocalizedText } from "../../src/shared/connectors/contracts.js";
import { isValidStorageProviderId, type StorageLocalizedText } from "../../src/shared/storage/connection-catalog.js";
import { storageConnectionsPath } from "../../src/shared/storage/connection-catalog.js";
import { storageBrowserApiPath, storageBrowserDownloadPath } from "../../src/shared/workspace-tools/storage-browser.js";
import { Database } from "bun:sqlite";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const fourLocales = (en: string, zhCN = en, zhHK = en, zhTW = en): ConnectorLocalizedText & StorageLocalizedText => ({
  en,
  "zh-CN": zhCN,
  "zh-HK": zhHK,
  "zh-TW": zhTW,
});

const admin = { owner: "admin", administrator: true };

async function tempRoot(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("B4 connectors: second same-protocol model provider binds to Harness runtime and model gateway without changing consumer code", async () => {
  const root = await tempRoot("panda-b4-model-");
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  cleanups.push(() => store.close());

  let activeKey = "secondary-provider-secret-v1";
  let inferenceCount = 0;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.headers.get("authorization") !== "Bearer " + activeKey) return new Response(null, { status: 401 });
      const pathname = new URL(req.url).pathname;
      if (pathname === "/v1/models") return Response.json({ data: [{ id: "qwen-plus" }] });
      if (pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string };
        expect(body.model).toBe("qwen-plus");
        inferenceCount += 1;
        return Response.json({ id: "cmpl-1", choices: [{ message: { role: "assistant", content: "ok" } }] });
      }
      return new Response(null, { status: 404 });
    },
  });
  cleanups.push(() => upstream.stop(true));

  const baseUrl = `http://127.0.0.1:${upstream.port}/v1`;
  const baseModelDef = systemPluginCatalog().require("connector", "model-provider");
  const secondaryModelDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "connector",
    typeId: "compatible-openai-gateway",
    revision: 1,
    adapterId: "model-provider",
    order: 2,
    data: {
      ...baseModelDef.data,
      title: fourLocales("Compatible OpenAI Gateway", "兼容 OpenAI 网关", "兼容 OpenAI 閘道", "相容 OpenAI 閘道"),
      summaryField: "baseUrl",
    },
  };
  const catalog = new SystemPluginCatalog([baseModelDef, secondaryModelDef]);
  const env = { PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]) };
  const types = installedConnectorTypes(new Map([["model-provider", () => modelConnectorAdapter(env)]]), catalog);
  expect(types.map((t) => [t.view.id, t.view.capabilities, t.view.summaryField])).toEqual([
    ["model-provider", ["model-api"], "baseUrl"],
    ["compatible-openai-gateway", ["model-api"], "baseUrl"],
  ]);

  const cipher = new CredentialCipher({ load: async () => ({ id: "k1", bytes: Buffer.alloc(32, 11) }) });
  const registry = new SystemConnectorRegistry(store, cipher, types);
  const modelResolver = new HarnessModelConnections(registry);

  const connectorId = randomUUID();
  const saved = await registry.save(admin, {
    id: connectorId,
    typeId: "compatible-openai-gateway",
    revision: 0,
    name: "Secondary Gateway",
    enabled: true,
    settings: { baseUrl, protocol: "chat-completions", model: "qwen-plus" },
    credentials: { apiKey: activeKey },
  });
  expect(JSON.stringify(saved)).not.toContain(activeKey);
  const verified = await registry.test(admin, connectorId, saved.revision);
  expect(verified.verification).toBe("verified");

  expect(await modelResolver.catalog(admin)).toEqual([
    { id: connectorId, name: "Secondary Gateway", model: "qwen-plus", protocol: "chat-completions" },
  ]);

  const harness = new HarnessRegistry(
    store,
    [
      {
        id: "codex",
        name: "Official",
        deployment: "local",
        kind: "codex",
        factory: {
          create: async () => {
            throw new Error("unused");
          },
        },
      },
      {
        id: "connected-chat",
        name: "Connected Chat",
        deployment: "container",
        kind: "qwen-code",
        modelConnectorProtocol: "chat-completions",
        factory: {
          create: async () => {
            throw new Error("unused");
          },
        },
      },
    ],
    modelResolver,
  );
  await harness.initialize();
  const createdRuntime = await harness.create(
    admin,
    {
      profileId: "connected-chat",
      name: "Secondary Connected Runtime",
      modelConnectorId: connectorId,
      enabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const runtime = await harness.require(admin, createdRuntime.receipt.runtimeId);
  const gateway = await openModelGateway(modelResolver, runtime, admin.owner, "chat-completions");
  cleanups.push(() => gateway.close());

  const invoke = () =>
    fetch(gateway.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + gateway.token, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "qwen-plus", messages: [{ role: "user", content: "hi" }] }),
    });
  expect((await invoke()).status).toBe(200);
  expect(inferenceCount).toBe(1);

  // Credential rotation invalidates unverified state, fences delayed stale test revisions, and resumes after re-verify.
  activeKey = "secondary-provider-secret-v2";
  const rotated = await registry.save(admin, {
    id: connectorId,
    typeId: "compatible-openai-gateway",
    revision: verified.revision,
    name: "Secondary Gateway",
    enabled: true,
    settings: { baseUrl, protocol: "chat-completions", model: "qwen-plus" },
    credentials: { apiKey: activeKey },
  });
  expect((await invoke()).status).toBe(403);
  await expect(registry.test(admin, connectorId, verified.revision)).rejects.toMatchObject({ code: "conflict" });
  await registry.test(admin, connectorId, rotated.revision);
  expect((await invoke()).status).toBe(200);
  expect(inferenceCount).toBe(2);
});

test("B4 connectors: second Git connector type works with workspace bindings & project checkouts, while capability escalation/restriction is enforced", async () => {
  const root = await tempRoot("panda-b4-git-");
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  cleanups.push(() => store.close());

  const baseGitDef = systemPluginCatalog().require("connector", "git-repository");
  const enterpriseGitDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "connector",
    typeId: "enterprise-gitlab",
    revision: 1,
    adapterId: "git-repository",
    order: 1,
    data: {
      ...baseGitDef.data,
      title: fourLocales("Enterprise GitLab", "企业 GitLab", "企業 GitLab", "企業 GitLab"),
      actions: ["observe-ssh-host-key", "checkout-project-code"],
    },
  };
  const workspaceOnlyGitDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "connector",
    typeId: "workspace-only-git",
    revision: 1,
    adapterId: "git-repository",
    order: 2,
    data: {
      ...baseGitDef.data,
      title: fourLocales("Workspace-only Git"),
      actions: ["observe-ssh-host-key"],
      capabilities: ["git-workspace"],
    },
  };

  // Escalating capabilities or unsupported actions on model-provider must fail closed.
  const baseModelDef = systemPluginCatalog().require("connector", "model-provider");
  expect(() =>
    installedConnectorTypes(
      new Map([["model-provider", () => modelConnectorAdapter({})]]),
      new SystemPluginCatalog([
        {
          ...baseModelDef,
          typeId: "escalated-model",
          data: { ...baseModelDef.data, capabilities: ["git-workspace"] },
        },
      ]),
    ),
  ).toThrow("Invalid connector plugin definition");
  expect(() =>
    installedConnectorTypes(
      new Map([["model-provider", () => modelConnectorAdapter({})]]),
      new SystemPluginCatalog([
        {
          ...baseModelDef,
          typeId: "bad-action-model",
          data: { ...baseModelDef.data, actions: ["observe-ssh-host-key"] },
        },
      ]),
    ),
  ).toThrow("Invalid connector plugin definition");

  const types = installedConnectorTypes(
    new Map([["git-repository", () => gitConnectorAdapter({}, async () => {})]]),
    new SystemPluginCatalog([baseGitDef, enterpriseGitDef, workspaceOnlyGitDef]),
  );
  const cipher = new CredentialCipher({ load: async () => ({ id: "k2", bytes: Buffer.alloc(32, 13) }) });
  const registry = new SystemConnectorRegistry(store, cipher, types);

  const enterpriseId = randomUUID();
  const repoUrl = "https://github.com/example-org/platform.git";
  const createdEnterprise = await registry.save(admin, {
    id: enterpriseId,
    typeId: "enterprise-gitlab",
    revision: 0,
    name: "Enterprise Repo",
    enabled: true,
    settings: { repository: repoUrl, method: "https", username: "oauth2" },
    credentials: { token: "glpat-secret-token" },
  });
  await registry.test(admin, enterpriseId, createdEnterprise.revision);

  const wsOnlyId = randomUUID();
  const wsOnlyCreated = await registry.save(admin, {
    id: wsOnlyId,
    typeId: "workspace-only-git",
    revision: 0,
    name: "Workspace Only Repo",
    enabled: true,
    settings: { repository: repoUrl, method: "https", username: "oauth2" },
    credentials: { token: "glpat-ws-only" },
  });
  await registry.test(admin, wsOnlyId, wsOnlyCreated.revision);

  // Create a real local git repository matching repoUrl to verify GitWorkspaceBindings + ProjectGitCheckouts!
  const workspaceDir = join(root, "workspace-checkout");
  await mkdir(workspaceDir, { recursive: true });
  expect(spawnSync("git", ["init", "-q"], { cwd: workspaceDir }).status).toBe(0);
  expect(spawnSync("git", ["remote", "add", "origin", repoUrl], { cwd: workspaceDir }).status).toBe(0);

  const bindings = new GitWorkspaceBindings(
    store,
    cipher,
    registry,
    (dir) => dir.startsWith(root),
    (_record, token) => [["url.http://127.0.0.1:17683/panda-git/" + token + ".insteadOf", repoUrl]],
  );
  const bound = await bindings.bind(admin, { connectorId: enterpriseId, workspace: workspaceDir, access: "read" });
  expect(bound.connectorId).toBe(enterpriseId);
  expect(bound.repository).toBe(repoUrl);

  const projectRoot = join(root, "project-1");
  await mkdir(projectRoot, { recursive: true });
  const checkouts = new ProjectGitCheckouts(
    store,
    registry,
    bindings,
    () => true,
    async () => projectRoot,
    (dir) => dir.startsWith(root),
    new GitEndpointPolicy({}),
  );
  // Only enterprise-gitlab opted into project-git-checkout; workspace-only-git is excluded and rejected on start!
  const projectCatalog = await checkouts.catalog(admin, "proj-1");
  expect(projectCatalog.connectors.map((c) => c.id)).toEqual([enterpriseId]);
  await expect(
    checkouts.start(admin, "proj-1", { id: randomUUID(), connectorId: wsOnlyId, access: "read" }),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

test("B4 publication targets: second same-protocol local and SFTP publication connectors work without changing ConnectionService or PublicationService", async () => {
  const root = await tempRoot("panda-b4-pub-");
  const targetDir = join(root, "published-sites");
  await mkdir(targetDir, { recursive: true });
  const db = new Database(":memory:");
  cleanups.push(() => db.close());

  const records = new ConnectionRepository(db);
  const secrets = new CredentialRepository(db);
  const targets = new LocalTargets([{ id: "main", path: targetDir }], () => []);

  const hostKey = "SHA256:" + Buffer.alloc(32, 3).toString("base64").replace(/=+$/, "");
  const hostKey2 = "SHA256:" + Buffer.alloc(32, 9).toString("base64").replace(/=+$/, "");

  const remoteState = new Map<string, string>();
  const mockSites = {
    async connect() {
      return {
        probe: async () => {},
        readText: async (p: string) => remoteState.get(p) ?? null,
        writeText: async (p: string, v: string) => {
          remoteState.set(p, v);
        },
        uploadDirectory: async () => {},
        activateRelease: async (_dir: string, release: string) => {
          remoteState.set("current", release);
        },
        removeDirectory: async () => {},
        listDirectories: async () => [],
        close: () => {},
      };
    },
  };

  // Register SECOND same-protocol local ("local-mirror") and SFTP ("sftp-staging") connectors!
  const registry = new ConnectionRegistry([
    localConnector(targets, "local-site"),
    localConnector(targets, "local-mirror"),
    sftpConnector(mockSites as never, { read: async () => ({ username: "deploy", privateKey: "k" }) }, "sftp-site"),
    sftpConnector(mockSites as never, { read: async () => ({ username: "deploy", privateKey: "k" }) }, "sftp-staging"),
  ]);
  const projectId = randomUUID();
  const service = new ConnectionService(records, registry, (id) => {
    if (id !== projectId) throw new Error("unknown project");
  });

  const localMirrorId = randomUUID();
  const createdLocal = await service.create("alice", {
    id: localMirrorId,
    projectId,
    name: "Local Mirror",
    connector: "local-mirror",
    root: "main",
    directory: "docs-mirror",
    publicUrl: "https://mirror.example.test/",
  });
  expect(createdLocal.connector).toBe("local-mirror");
  expect(service.owned("alice", localMirrorId).capabilities).toEqual({
    localDestination: true,
    remoteRecovery: false,
  });

  const sftpStagingId = randomUUID();
  const createdSftp = await service.create("alice", {
    id: sftpStagingId,
    projectId,
    name: "SFTP Staging",
    connector: "sftp-staging",
    host: "staging.example.test",
    port: 22,
    username: "deploy",
    hostKey,
    directory: "/srv/www/staging",
    publicUrl: "https://staging.example.test/",
  });
  expect(createdSftp.connector).toBe("sftp-staging");
  const withCred = records.changeCredential("alice", sftpStagingId, createdSftp.version, () => ({ revision: 1 }));
  expect(service.owned("alice", sftpStagingId).capabilities).toEqual({
    localDestination: false,
    remoteRecovery: true,
  });

  // Host trust rotation works on second SFTP connector via capability check, not hardcoded "sftp-site".
  const trust = new SftpHostTrust(service, records);
  const rotatedHost = trust.replace("alice", sftpStagingId, { version: withCred.version, hostKey: hostKey2 });
  expect(rotatedHost.trustPending).toBe(true);
  const tested = await service.test("alice", sftpStagingId, rotatedHost.version);
  expect(tested.connection.trustPending).toBe(false);

  // SitePublicationWorkflows prepare + recover honors localDestination and remoteRecovery capabilities!
  let destinationChecks = 0;
  let currentUrl = "https://mirror.example.test";
  const htmlBytes = Buffer.from("<!doctype html><title>ok</title>");
  const htmlSha = createHash("sha256").update(htmlBytes).digest("hex");
  const buildId = randomUUID();
  const spaceId = randomUUID();
  const pubStore = new PublicationRepository(db);
  const pubService = new PublicationService(
    {
      authorize: () => ({
        assertCurrent: () => {},
        assertDestination: () => {
          destinationChecks += 1;
        },
      }),
      capture: async () => ({
        projectId,
        sourceProjectId: projectId,
        spaceId,
        build: {
          id: buildId,
          site: { title: "Docs", url: currentUrl, basePath: "/", locale: "en" },
          engine: "hexo" as const,
          inputHash: htmlSha,
          sources: [],
          image: null,
        },
        artifact: {
          protocol: 1 as const,
          bytes: htmlBytes.byteLength,
          files: [{ path: "index.html", data: htmlBytes.toString("base64"), sha256: htmlSha }],
        },
      }),
    },
    service,
    pubStore,
    () => {},
  );

  const localPlan = await pubService.prepare("alice", {
    id: randomUUID(),
    projectId,
    buildId,
    connectionId: localMirrorId,
    connectionVersion: createdLocal.version,
  });
  expect(destinationChecks).toBeGreaterThan(0);
  // Local mirror lacks remoteRecovery -> recover rejects with 409 conflict!
  await expect(pubService.recover("alice", localPlan.plan.id, localPlan.plan.fingerprint)).rejects.toMatchObject({
    status: 409,
  });

  // SFTP staging has remoteRecovery -> prepare skips local destination check and adapter lookup succeeds!
  const beforeSftpChecks = destinationChecks;
  currentUrl = "https://staging.example.test";
  const sftpPlan = await pubService.prepare("alice", {
    id: randomUUID(),
    projectId,
    buildId,
    connectionId: sftpStagingId,
    connectionVersion: tested.connection.version,
  });
  expect(destinationChecks).toBe(beforeSftpChecks);

  const adapterResolver = siteDeliveryAdapters(
    targets,
    mockSites as never,
    (o, id) => service.owned(o, id),
    { read: async () => ({}) },
    {
      "sftp-staging": createRemoteSiteDeliveryFactory(mockSites as never, (o, id) => service.owned(o, id), {
        read: async () => ({}),
      }),
    },
  );
  expect(adapterResolver("alice", sftpPlan.plan)).toBeDefined();
  expect(() =>
    adapterResolver("alice", {
      ...sftpPlan.plan,
      connection: { ...tested.connection, connector: "constructor" as never },
    }),
  ).toThrow();
  void secrets;
});

test("B4 storage: fourth S3-compatible brand (Cloudflare R2) and a non-object browse-only protocol work declaratively with capability enforcement", async () => {
  const root = await tempRoot("panda-b4-storage-");
  const baseCatalog = systemPluginCatalog();
  const s3Def = baseCatalog.require("storage", "s3");
  const ossDef = baseCatalog.require("storage", "oss");
  const driveDef = baseCatalog.require("storage", "google-drive");

  // 1. Add a 4th S3-compatible brand ("r2") with 4-locale brand title, plus a read-only S3 brand ("s3-readonly" without object-read-write/download),
  // plus a custom non-object browse-only protocol ("webdav-archive" without object-read-write or credential-rotation).
  const r2Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "r2",
    revision: 1,
    adapterId: "object-s3",
    order: 3,
    data: {
      label: fourLocales("Cloudflare R2", "Cloudflare R2 对象存储", "Cloudflare R2 物件儲存", "Cloudflare R2 物件儲存"),
      icon: "cloud",
      scope: "registered",
      defaultEndpoint: "https://{region}.r2.cloudflarestorage.com",
      allowPathStyle: false,
      regionPlaceholder: "auto",
    },
  };
  const readonlyS3Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "s3-archive-ro",
    revision: 1,
    adapterId: "object-s3",
    order: 4,
    data: {
      label: fourLocales("Read-only S3 Archive"),
      icon: "database",
      scope: "registered",
      defaultEndpoint: "https://s3.{region}.amazonaws.com",
      allowPathStyle: true,
      capabilities: ["direct-registration", "browse"],
    },
  };
  const webdavDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "webdav-archive",
    revision: 1,
    adapterId: "archive-browse",
    order: 5,
    data: {
      label: fourLocales("Archive Vault", "归档库", "歸檔庫", "歸檔庫"),
      icon: "folderOpen",
      scope: "registered",
    },
  };

  // Reject capability escalation on google-drive (cannot claim object-read-write!) and prototype provider IDs!
  expect(isValidStorageProviderId("constructor")).toBe(false);
  expect(isValidStorageProviderId("__proto__")).toBe(false);
  expect(() =>
    installedStorageTypes(
      new SystemPluginCatalog([
        {
          ...driveDef,
          typeId: "escalated-drive",
          data: { ...driveDef.data, capabilities: ["oauth-consent", "object-read-write"] },
        },
      ]),
    ),
  ).toThrow("Invalid storage plugin");

  const customCatalog = new SystemPluginCatalog([s3Def, ossDef, driveDef, r2Def, readonlyS3Def, webdavDef]);
  const providers = installedStorageTypes(
    customCatalog,
    new Map([
      [
        "archive-browse",
        (plugin) => ({
          id: plugin.typeId,
          adapter: "archive-browse",
          label: plugin.data.label as StorageLocalizedText,
          icon: "folderOpen",
          capabilities: ["direct-registration", "browse"],
          registration: {
            mode: "custom-direct",
            fields: [
              { id: "vaultUrl", label: fourLocales("Vault URL"), kind: "url", required: true, maxLength: 512 },
              {
                id: "apiToken",
                label: fourLocales("Token"),
                kind: "password",
                required: true,
                maxLength: 512,
                secret: true,
              },
            ],
          },
          browser: { rootLabel: "root", opaqueFolderIds: true },
        }),
      ],
    ]),
  );
  expect(providers.map((p) => p.id)).toEqual(["s3", "oss", "google-drive", "r2", "s3-archive-ro", "webdav-archive"]);

  const archiveAdapter: StorageProtocolAdapter = {
    id: "archive-browse",
    capabilities: ["direct-registration", "browse"],
    async register({ type, input, save }) {
      const { id, name, field } = parseRegistrationFields(input);
      const vaultUrl = new URL(field("vaultUrl", 512)).origin;
      const apiToken = field("apiToken", 512);
      return save({ id, name, provider: type.id, account: vaultUrl }, { apiToken });
    },
    async openBrowser({ type, connection, readSecret }) {
      const secret = await readSecret();
      expect(secret.apiToken).toBe("vault-secret-token");
      return {
        name: connection.name,
        provider: connection.provider,
        presentation: { label: type?.label, icon: type?.icon, opaqueFolderIds: true },
        async list(folder) {
          return {
            location: "account" in connection ? connection.account : "",
            path: folder ? [{ id: folder, name: "Reports" }] : [],
            parent: "",
            next: "",
            entries: [
              {
                kind: "file",
                id: "doc-1",
                name: "Summary.pdf",
                bytes: 42,
                // Even if an adapter populates download/openUrl, declared capabilities strip unauthorized actions!
                download: true,
                openUrl: "https://vault.example.test/doc-1",
              },
            ],
          };
        },
        async download() {
          return { name: "Summary.pdf", response: new Response("forbidden"), signal: new AbortController().signal };
        },
      };
    },
  };

  const feature = createOriginalStorageFeature({
    stateRoot: root,
    providers,
    protocolAdapters: new Map([["archive-browse", archiveAdapter]]),
    administrator: () => true,
    authenticationConfigured: () => true,
  });

  // 2. Register R2 (4th S3-compatible brand) -> supports objectTarget, rotation, and Original Storage placement!
  const r2Id = randomUUID();
  const r2Conn = await feature.storage.registerConnection({
    id: r2Id,
    name: "Media R2",
    provider: "r2",
    bucket: "media-r2-bucket",
    region: "auto",
    prefix: "assets",
    forcePathStyle: true, // R2 descriptor has allowPathStyle=false -> coerced to false!
    accessKeyId: "r2Access123",
    secretAccessKey: "r2Secret456",
  });
  expect(r2Conn).toMatchObject({
    id: r2Id,
    provider: "r2",
    endpoint: "https://auto.r2.cloudflarestorage.com",
    forcePathStyle: false,
  });
  await feature.storage.rotateObject({
    action: "rotate",
    id: r2Id,
    operationId: randomUUID(),
    credentialRevision: 1,
    credentials: { accessKeyId: "r2AccessRotated", secretAccessKey: "r2SecretRotated" },
  });
  const placed = await feature.configuration.save({
    action: "placement",
    revision: 0,
    operationId: randomUUID(),
    mode: "s3",
    kinds: ["image"],
    profileId: r2Id,
  });
  expect(placed.settings.activeProfileId).toBe(r2Id);
  expect((await feature.configuration.writeTarget("image"))?.credentialRevision).toBe(2);

  // 3. Register read-only S3 archive & non-object Archive Vault -> neither can be selected for Original Storage placement or key rotation!
  const roS3Id = randomUUID();
  await feature.storage.registerConnection({
    id: roS3Id,
    name: "Audit S3 RO",
    provider: "s3-archive-ro",
    bucket: "audit-ro-bucket",
    region: "us-east-1",
    accessKeyId: "roAccess",
    secretAccessKey: "roSecret",
  });
  const vaultId = randomUUID();
  await feature.storage.registerConnection({
    id: vaultId,
    name: "Team Vault",
    provider: "webdav-archive",
    vaultUrl: "https://vault.example.test",
    apiToken: "vault-secret-token",
  });

  for (const nonWritableId of [roS3Id, vaultId]) {
    await expect(
      feature.configuration.save({
        action: "placement",
        revision: placed.settings.revision,
        operationId: randomUUID(),
        mode: "s3",
        kinds: ["image"],
        profileId: nonWritableId,
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
    await expect(
      feature.storage.rotateObject({
        action: "rotate",
        id: nonWritableId,
        operationId: randomUUID(),
        credentialRevision: 1,
        credentials: { accessKeyId: "x", secretAccessKey: "y" },
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
  }

  // 4. Verify list() secrets non-leakage & client capability projections (originalStorageHtml, labels, icons, browser presentation).
  const listed = await feature.storage.list();
  expect(JSON.stringify(listed)).not.toContain("r2SecretRotated");
  expect(JSON.stringify(listed)).not.toContain("vault-secret-token");

  const t = (key: string) => key;
  expect(formatStorageProviderLabel("r2", t as never, "zh-CN", providers)).toBe("Cloudflare R2 对象存储");
  expect(formatStorageProviderLabel("webdav-archive", t as never, "zh-TW", providers)).toBe("歸檔庫");
  expect(resolveStorageProviderIcon("r2", providers)).toBe("cloud");
  expect(resolveStorageProviderIcon("webdav-archive", providers)).toBe("folderOpen");

  const r2Listed = listed.find((c) => c.id === r2Id)!;
  const roListed = listed.find((c) => c.id === roS3Id)!;
  const vaultListed = listed.find((c) => c.id === vaultId)!;
  expect(connectionSupportsCapability(r2Listed, "object-read-write", providers)).toBe(true);
  expect(connectionSupportsCapability(roListed, "object-read-write", providers)).toBe(false);
  expect(connectionSupportsCapability(vaultListed, "object-read-write", providers)).toBe(false);

  const placementMarkup = originalStorageHtml(
    t as never,
    listed,
    { kinds: ["image"], profileId: r2Id },
    false,
    false,
    providers,
  );
  expect(placementMarkup).toContain("Media R2 · Cloudflare R2");
  expect(placementMarkup).not.toContain("Audit S3 RO");
  expect(placementMarkup).not.toContain("Team Vault");
  expect(placementMarkup).toContain("storage.drivePlacementHint");

  // 5. Verify storageBrowserRoutes serves browse-only Vault with presentation metadata while blocking disabled download & external-links!
  const [browseRoute] = storageBrowserRoutes({
    storage: feature.storage,
    authenticationConfigured: () => true,
    administrator: () => true,
  });
  const server = createServer((req, res) => {
    void browseRoute!.handler({
      req,
      res,
      url: new URL(req.url!, "http://127.0.0.1"),
      params: {},
      remoteAddress: "127.0.0.1",
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;

  const listRes = await fetch(`http://127.0.0.1:${port}${storageBrowserApiPath}?connection=${vaultId}&folder=f1`);
  expect(listRes.status).toBe(200);
  const page = (await listRes.json()) as {
    provider: string;
    presentation?: { opaqueFolderIds?: boolean };
    entries: Array<{ name: string; download?: boolean; openUrl?: string }>;
  };
  expect(page.provider).toBe("webdav-archive");
  expect(page.presentation?.opaqueFolderIds).toBe(true);
  expect(resolveStorageBrowserPresentation(page.provider, page.presentation as never, providers).opaqueFolderIds).toBe(
    true,
  );
  // Both download and external-links were omitted from capabilities, so entry actions are stripped and download endpoint returns 403!
  expect(page.entries).toEqual([{ kind: "file", id: "doc-1", name: "Summary.pdf", bytes: 42 }]);

  const dlRes = await fetch(`http://127.0.0.1:${port}${storageBrowserDownloadPath}?connection=${vaultId}&file=doc-1`);
  expect(dlRes.status).toBe(403);
});

test("B4 storage HTTP & client wire contract: registration routes serve providerCatalog, client decoder accepts custom brands, falls back for legacy payloads, and rejects malformed catalogs", async () => {
  const root = await tempRoot("panda-b4-wire-");
  const baseCatalog = systemPluginCatalog();
  const s3Def = baseCatalog.require("storage", "s3");
  const r2Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "r2",
    revision: 1,
    adapterId: "object-s3",
    order: 3,
    data: {
      label: fourLocales("Cloudflare R2"),
      icon: "cloud",
      scope: "registered",
      defaultEndpoint: "https://{region}.r2.cloudflarestorage.com",
      allowPathStyle: false,
      regionPlaceholder: "auto",
    },
  };
  const providers = installedStorageTypes(new SystemPluginCatalog([s3Def, r2Def]));
  const feature = createOriginalStorageFeature({
    stateRoot: root,
    providers,
    administrator: () => true,
    authenticationConfigured: () => true,
  });

  const regRoute = feature.routes.find(
    (r) => r.path === storageConnectionsPath || (Array.isArray(r.path) && r.path.includes(storageConnectionsPath)),
  )!;
  const server = createServer((req, res) => {
    void regRoute.handler({
      req,
      res,
      url: new URL(req.url!, "http://127.0.0.1"),
      params: {},
      remoteAddress: "127.0.0.1",
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;

  // POST custom S3-compatible brand "r2" through real HTTP route.
  const id = randomUUID();
  const postRes = await fetch(`${origin}${storageConnectionsPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, Host: `127.0.0.1:${port}` },
    body: JSON.stringify({
      id,
      name: "Edge R2",
      provider: "r2",
      bucket: "edge-r2-bucket",
      region: "auto",
      accessKeyId: "edgeAccess",
      secretAccessKey: "edgeSecretValue",
    }),
  });
  expect(postRes.status).toBe(200);

  // GET catalog through real HTTP route & decode via client listStorageConnections!
  const originalFetch = globalThis.fetch;
  let mockPayload: unknown = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (raw === storageConnectionsPath) {
      if (mockPayload !== null) return Response.json(mockPayload);
      return originalFetch(`${origin}${storageConnectionsPath}`, init);
    }
    return originalFetch(input as never, init);
  }) as typeof fetch;
  cleanups.push(() => {
    globalThis.fetch = originalFetch;
  });

  const decoded = await listStorageConnections(new AbortController().signal);
  expect(decoded.providers).toEqual(["s3", "r2"]);
  expect(decoded.providerCatalog.map((p) => [p.id, p.registration.mode])).toEqual([
    ["s3", "object-s3"],
    ["r2", "object-s3"],
  ]);
  expect(decoded.connections).toHaveLength(1);
  expect(JSON.stringify(decoded)).not.toContain("edgeSecretValue");

  // Legacy server omitting providerCatalog synthesizes built-in descriptors cleanly.
  mockPayload = { connections: [], providers: ["s3", "google-drive"] };
  const legacyDecoded = await listStorageConnections(new AbortController().signal);
  expect(legacyDecoded.providerCatalog.map((p) => [p.id, p.registration.mode])).toEqual([
    ["s3", "object-s3"],
    ["google-drive", "oauth-consent"],
  ]);

  // Malformed/prototype providerCatalog fails closed with StorageConnectionError.
  mockPayload = {
    connections: [],
    providers: ["constructor"],
    providerCatalog: [
      {
        id: "constructor",
        adapter: "object-s3",
        label: "storageConnections.s3Compatible",
        icon: "cloud",
        capabilities: ["browse"],
        registration: { mode: "object-s3", defaultEndpoint: "https://x", allowPathStyle: false },
      },
    ],
  };
  await expect(listStorageConnections(new AbortController().signal)).rejects.toThrow("storageConnections.unavailable");
});

test("B4-01 & B4-03: read-only S3 lists directories without object-read-write, blocks downloads/placement/rotation, fails closed across plugin removal, and recovers on plugin restoration", async () => {
  const root = await tempRoot("panda-b4-ro-lifecycle-");
  let s3ListHits = 0;
  let s3GetHits = 0;
  const mockS3 = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        s3ListHits += 1;
        const prefix = url.searchParams.get("prefix") ?? "";
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>audit-ro-bucket</Name>
  <Prefix>${prefix}</Prefix>
  <KeyCount>2</KeyCount>
  <MaxKeys>1000</MaxKeys>
  <IsTruncated>false</IsTruncated>
  <CommonPrefixes><Prefix>${prefix}2026/</Prefix></CommonPrefixes>
  <Contents>
    <Key>${prefix}ledger.csv</Key>
    <LastModified>2026-12-11T10:00:00.000Z</LastModified>
    <ETag>"etag-ledger-1"</ETag>
    <Size>21</Size>
  </Contents>
</ListBucketResult>`;
        return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
      }
      if (req.method === "GET" && url.pathname.endsWith("/ledger.csv")) {
        s3GetHits += 1;
        return new Response("id,amount\n1,100.00\n", {
          status: 200,
          headers: { "content-type": "text/csv", "content-length": "19" },
        });
      }
      return new Response(null, { status: 405 });
    },
  });
  cleanups.push(() => mockS3.stop(true));
  const s3Endpoint = `http://127.0.0.1:${mockS3.port}`;

  const baseCatalog = systemPluginCatalog();
  const s3Def = baseCatalog.require("storage", "s3");
  const ossDef = baseCatalog.require("storage", "oss");
  const driveDef = baseCatalog.require("storage", "google-drive");
  const r2Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "r2",
    revision: 1,
    adapterId: "object-s3",
    order: 4,
    data: {
      label: fourLocales("Cloudflare R2"),
      icon: "cloud",
      scope: "registered",
      defaultEndpoint: "https://{region}.r2.cloudflarestorage.com",
      allowPathStyle: true,
      regionPlaceholder: "auto",
    },
  };
  const readonlyS3Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "s3-archive-ro",
    revision: 1,
    adapterId: "object-s3",
    order: 5,
    data: {
      label: fourLocales("Read-Only S3 Archive"),
      icon: "database",
      scope: "registered",
      capabilities: ["direct-registration", "browse"],
      defaultEndpoint: "https://s3.{region}.amazonaws.com",
      allowPathStyle: true,
      regionPlaceholder: "us-east-1",
    },
  };
  const browseDownloadS3Def: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "s3-archive-dl",
    revision: 1,
    adapterId: "object-s3",
    order: 6,
    data: {
      label: fourLocales("Downloadable S3 Archive"),
      icon: "database",
      scope: "registered",
      capabilities: ["direct-registration", "browse", "download"],
      defaultEndpoint: "https://s3.{region}.amazonaws.com",
      allowPathStyle: true,
      regionPlaceholder: "us-east-1",
    },
  };

  const fullProviders = installedStorageTypes(
    new SystemPluginCatalog([s3Def, ossDef, driveDef, r2Def, readonlyS3Def, browseDownloadS3Def]),
  );
  const builtinOnlyProviders = installedStorageTypes(new SystemPluginCatalog([s3Def, ossDef, driveDef]));

  const mountBrowserServer = async (feature: ReturnType<typeof createOriginalStorageFeature>) => {
    const [route] = storageBrowserRoutes({
      storage: feature.storage,
      authenticationConfigured: () => true,
      administrator: () => true,
    });
    const srv = createServer((req, res) => {
      void route!.handler({
        req,
        res,
        url: new URL(req.url!, "http://127.0.0.1"),
        params: {},
        remoteAddress: "127.0.0.1",
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => srv.close(() => resolve())));
    return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  };

  // Phase 1: Full providers installed.
  const phase1 = createOriginalStorageFeature({
    stateRoot: root,
    providers: fullProviders,
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const roId = randomUUID();
  await phase1.storage.registerConnection({
    id: roId,
    name: "Audit S3 RO",
    provider: "s3-archive-ro",
    endpoint: s3Endpoint,
    bucket: "audit-ro-bucket",
    region: "us-east-1",
    prefix: "reports",
    forcePathStyle: true,
    accessKeyId: "roAccessKey",
    secretAccessKey: "roSecretValue",
  });
  const dlId = randomUUID();
  await phase1.storage.registerConnection({
    id: dlId,
    name: "Audit S3 DL",
    provider: "s3-archive-dl",
    endpoint: s3Endpoint,
    bucket: "audit-ro-bucket",
    region: "us-east-1",
    prefix: "reports",
    forcePathStyle: true,
    accessKeyId: "dlAccessKey",
    secretAccessKey: "dlSecretValue",
  });
  const r2Id = randomUUID();
  await phase1.storage.registerConnection({
    id: r2Id,
    name: "Writable R2",
    provider: "r2",
    endpoint: s3Endpoint,
    bucket: "audit-ro-bucket",
    region: "auto",
    forcePathStyle: true,
    accessKeyId: "r2AccessV1",
    secretAccessKey: "r2SecretV1",
  });
  await phase1.storage.rotateObject({
    action: "rotate",
    id: r2Id,
    operationId: randomUUID(),
    credentialRevision: 1,
    credentials: { accessKeyId: "r2AccessV2", secretAccessKey: "r2SecretV2" },
  });
  expect((await phase1.storage.objectTarget(r2Id))?.credentialRevision).toBe(2);

  // B4-03: Read-only S3 ("browse" without "object-read-write") opens browser & lists S3 XML, strips download, blocks GET /download, and keeps objectTarget null!
  expect(await phase1.storage.objectTarget(roId)).toBeNull();
  expect(await phase1.storage.objectTarget(dlId)).toBeNull();
  const phase1Origin = await mountBrowserServer(phase1);

  const roListRes = await fetch(`${phase1Origin}${storageBrowserApiPath}?connection=${roId}`);
  expect(roListRes.status).toBe(200);
  const roPage = (await roListRes.json()) as {
    provider: string;
    location: string;
    entries: Array<{ kind: string; id: string; name: string; download?: boolean }>;
  };
  expect(roPage.provider).toBe("s3-archive-ro");
  expect(roPage.location).toBe("audit-ro-bucket/reports");
  expect(roPage.entries).toEqual([
    { kind: "folder", id: "reports/2026/", name: "2026" },
    { kind: "file", id: "reports/ledger.csv", name: "ledger.csv", bytes: 21, modified: "2026-12-11T10:00:00.000Z" },
  ]);
  expect(s3ListHits).toBe(1);

  const roDlRes = await fetch(
    `${phase1Origin}${storageBrowserDownloadPath}?connection=${roId}&file=${encodeURIComponent("reports/ledger.csv")}`,
  );
  expect(roDlRes.status).toBe(403);
  expect(s3GetHits).toBe(0);

  // Control: browse+download S3 brand lists with download=true and serves GET /download while still denying placement & key rotation!
  const dlListRes = await fetch(`${phase1Origin}${storageBrowserApiPath}?connection=${dlId}`);
  expect(dlListRes.status).toBe(200);
  const dlPage = (await dlListRes.json()) as { entries: Array<{ kind: string; download?: boolean }> };
  expect(dlPage.entries.find((entry) => entry.kind === "file")?.download).toBe(true);
  const dlFileRes = await fetch(
    `${phase1Origin}${storageBrowserDownloadPath}?connection=${dlId}&file=${encodeURIComponent("reports/ledger.csv")}`,
  );
  expect(dlFileRes.status).toBe(200);
  expect(await dlFileRes.text()).toBe("id,amount\n1,100.00\n");
  expect(s3GetHits).toBe(1);

  for (const readOnlyId of [roId, dlId]) {
    await expect(
      phase1.configuration.save({
        action: "placement",
        revision: 0,
        operationId: randomUUID(),
        mode: "s3",
        kinds: ["image"],
        profileId: readOnlyId,
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
    await expect(
      phase1.storage.rotateObject({
        action: "rotate",
        id: readOnlyId,
        operationId: randomUUID(),
        credentialRevision: 1,
        credentials: { accessKeyId: "escalated", secretAccessKey: "escalated" },
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
  }

  // Phase 2 (B4-01): Restart keeping private files, but remove custom plugins (s3-archive-ro, s3-archive-dl, r2).
  const phase2 = createOriginalStorageFeature({
    stateRoot: root,
    providers: builtinOnlyProviders,
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const phase2Listed = await phase2.storage.list();
  expect(phase2Listed.map((c) => c.id).sort()).toEqual([roId, dlId, r2Id].sort());
  expect(JSON.stringify(phase2Listed)).not.toContain("roSecretValue");
  expect(JSON.stringify(phase2Listed)).not.toContain("r2SecretV2");

  // Removed custom connections MUST fail closed on server: no objectTarget, no browse, no download, no rotation, no placement!
  for (const removedId of [roId, dlId, r2Id]) {
    expect(await phase2.storage.objectTarget(removedId)).toBeNull();
    expect(await phase2.storage.browseConnection(removedId)).toBeNull();
    expect(await phase2.storage.openBrowser(removedId, new AbortController().signal, {} as never)).toBeNull();
    await expect(
      phase2.configuration.save({
        action: "placement",
        revision: 0,
        operationId: randomUUID(),
        mode: "s3",
        kinds: ["image"],
        profileId: removedId,
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
    await expect(
      phase2.storage.rotateObject({
        action: "rotate",
        id: removedId,
        operationId: randomUUID(),
        credentialRevision: removedId === r2Id ? 2 : 1,
        credentials: { accessKeyId: "tamperKey", secretAccessKey: "tamperSecret" },
      }),
    ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
  }

  const phase2Origin = await mountBrowserServer(phase2);
  expect((await fetch(`${phase2Origin}${storageBrowserApiPath}?connection=${roId}`)).status).toBe(404);
  expect(
    (
      await fetch(
        `${phase2Origin}${storageBrowserDownloadPath}?connection=${roId}&file=${encodeURIComponent("reports/ledger.csv")}`,
      )
    ).status,
  ).toBe(404);

  // Client capability projection MUST also fail closed when provider is absent from authoritative providerCatalog,
  // while distinguishing legacy responses that omitted providerCatalog (catalog === undefined) and legacy s-* original profiles.
  const roPhase2Conn = phase2Listed.find((c) => c.id === roId)!;
  for (const cap of ["browse", "download", "object-read-write", "credential-rotation"] as const) {
    expect(connectionSupportsCapability(roPhase2Conn, cap, builtinOnlyProviders)).toBe(false);
    expect(connectionSupportsCapability(roPhase2Conn, cap, undefined)).toBe(false);
  }
  const builtinS3Conn = { ...roPhase2Conn, id: randomUUID(), provider: "s3" };
  expect(connectionSupportsCapability(builtinS3Conn, "object-read-write", undefined)).toBe(true);
  expect(connectionSupportsCapability(builtinS3Conn, "object-read-write", [])).toBe(false);
  const legacyOriginalProfile = {
    ...roPhase2Conn,
    id: "s-" + "a".repeat(40),
    provider: "s3",
    originalStorage: "retained" as const,
  };
  expect(connectionSupportsCapability(legacyOriginalProfile, "object-read-write", [])).toBe(true);

  const phase2PlacementHtml = originalStorageHtml(
    ((k: string) => k) as never,
    phase2Listed,
    { kinds: ["image"], profileId: "" },
    false,
    false,
    builtinOnlyProviders,
  );
  expect(phase2PlacementHtml).not.toContain("Audit S3 RO");
  expect(phase2PlacementHtml).not.toContain("Writable R2");

  // Phase 3: Restore full provider descriptors -> read-only S3 browse recovers without privilege escalation, and r2 credentialRevision remains 2!
  const phase3 = createOriginalStorageFeature({
    stateRoot: root,
    providers: fullProviders,
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  expect(await phase3.storage.objectTarget(roId)).toBeNull();
  expect((await phase3.storage.objectTarget(r2Id))?.credentialRevision).toBe(2);
  const phase3Origin = await mountBrowserServer(phase3);
  expect((await fetch(`${phase3Origin}${storageBrowserApiPath}?connection=${roId}`)).status).toBe(200);
  expect(
    (
      await fetch(
        `${phase3Origin}${storageBrowserDownloadPath}?connection=${roId}&file=${encodeURIComponent("reports/ledger.csv")}`,
      )
    ).status,
  ).toBe(403);
  await expect(
    phase3.storage.rotateObject({
      action: "rotate",
      id: roId,
      operationId: randomUUID(),
      credentialRevision: 1,
      credentials: { accessKeyId: "stillDenied", secretAccessKey: "stillDenied" },
    }),
  ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
});

test("B4-02: connector manifest declaring explicit empty capabilities: [] is excluded from model and git catalogs, resolution, gateway, and workspace checkouts", async () => {
  const root = await tempRoot("panda-b4-empty-caps-");
  const store = new SQLiteHarnessMetadata(join(root, "connectors.sqlite"));
  cleanups.push(() => store.close());

  let modelInferenceHits = 0;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === "/v1/models") return Response.json({ data: [{ id: "qwen-plus" }] });
      if (pathname === "/v1/chat/completions") {
        modelInferenceHits += 1;
        return Response.json({ id: "cmpl-should-not-run", choices: [] });
      }
      return new Response(null, { status: 404 });
    },
  });
  cleanups.push(() => upstream.stop(true));
  const baseUrl = `http://127.0.0.1:${upstream.port}/v1`;

  const baseCatalog = systemPluginCatalog();
  const baseModelDef = baseCatalog.require("connector", "model-provider");
  const baseGitDef = baseCatalog.require("connector", "git-repository");
  const zeroCapModelDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "connector",
    typeId: "disabled-model-connector",
    revision: 1,
    adapterId: "model-provider",
    order: 3,
    data: {
      ...baseModelDef.data,
      title: fourLocales("No-Capability Model"),
      capabilities: [],
    },
  };
  const zeroCapGitDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "connector",
    typeId: "disabled-git-connector",
    revision: 1,
    adapterId: "git-repository",
    order: 4,
    data: {
      ...baseGitDef.data,
      title: fourLocales("No-Capability Git"),
      capabilities: [],
    },
  };

  const repoUrl = "https://github.com/example-org/zero-cap-repo.git";
  const env = { PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]) };
  const types = installedConnectorTypes(
    new Map([
      ["model-provider", () => modelConnectorAdapter(env)],
      ["git-repository", () => gitConnectorAdapter({}, async () => {})],
    ]),
    new SystemPluginCatalog([baseModelDef, baseGitDef, zeroCapModelDef, zeroCapGitDef]),
  );
  expect(types.find((t) => t.view.id === "disabled-model-connector")?.view.capabilities).toEqual([]);
  expect(types.find((t) => t.view.id === "disabled-git-connector")?.view.capabilities).toEqual([]);
  // Control: undeclared capabilities inherit adapter defaults.
  expect(types.find((t) => t.view.id === "model-provider")?.view.capabilities).toEqual(["model-api"]);
  expect(types.find((t) => t.view.id === "git-repository")?.view.capabilities).toEqual([
    "git-workspace",
    "project-git-checkout",
  ]);

  const cipher = new CredentialCipher({ load: async () => ({ id: "k1", bytes: Buffer.alloc(32, 29) }) });
  const registry = new SystemConnectorRegistry(store, cipher, types);

  // Save & verify both zero-capability connectors and positive control model + git connectors.
  const controlModelId = randomUUID();
  const savedControlModel = await registry.save(admin, {
    id: controlModelId,
    typeId: "model-provider",
    revision: 0,
    name: "Control Model",
    enabled: true,
    settings: { baseUrl, protocol: "chat-completions", model: "qwen-plus" },
    credentials: { apiKey: "secret-key" },
  });
  await registry.test(admin, controlModelId, savedControlModel.revision);

  const zeroModelId = randomUUID();
  const savedZeroModel = await registry.save(admin, {
    id: zeroModelId,
    typeId: "disabled-model-connector",
    revision: 0,
    name: "Zero Cap Model",
    enabled: true,
    settings: { baseUrl, protocol: "chat-completions", model: "qwen-plus" },
    credentials: { apiKey: "secret-key" },
  });
  expect((await registry.test(admin, zeroModelId, savedZeroModel.revision)).verification).toBe("verified");

  const controlGitId = randomUUID();
  const savedControlGit = await registry.save(admin, {
    id: controlGitId,
    typeId: "git-repository",
    revision: 0,
    name: "Control Git",
    enabled: true,
    settings: { repository: repoUrl, method: "https", username: "oauth2" },
    credentials: { token: "git-control-token" },
  });
  expect((await registry.test(admin, controlGitId, savedControlGit.revision)).verification).toBe("verified");

  const zeroGitId = randomUUID();
  const savedZeroGit = await registry.save(admin, {
    id: zeroGitId,
    typeId: "disabled-git-connector",
    revision: 0,
    name: "Zero Cap Git",
    enabled: true,
    settings: { repository: repoUrl, method: "https", username: "oauth2" },
    credentials: { token: "git-token" },
  });
  expect((await registry.test(admin, zeroGitId, savedZeroGit.revision)).verification).toBe("verified");

  // 1. Model capability consumers reject zeroModelId across catalog, resolveByCapability, HarnessRegistry, and openModelGateway!
  expect((await registry.listByCapability(admin, "model-api")).map((c) => c.id)).toEqual([controlModelId]);
  const modelConnections = new HarnessModelConnections(registry);
  expect((await modelConnections.catalog(admin)).map((c) => c.id)).toEqual([controlModelId]);
  await expect(registry.resolveByCapability(admin, zeroModelId, "model-api")).rejects.toMatchObject({
    code: "invalidInput",
  });

  const harnessRegistry = new HarnessRegistry(
    store,
    [
      {
        id: "codex",
        name: "Official",
        deployment: "local",
        kind: "codex",
        factory: {
          create: async () => {
            throw new Error("unused");
          },
        },
      },
      {
        id: "connected-chat",
        name: "Connected Chat",
        deployment: "container",
        kind: "qwen-code",
        modelConnectorProtocol: "chat-completions",
        factory: {
          create: async () => {
            throw new Error("unused");
          },
        },
      },
    ],
    modelConnections,
  );
  await harnessRegistry.initialize();
  await expect(
    harnessRegistry.create(
      admin,
      {
        profileId: "connected-chat",
        name: "Zero Cap Qwen",
        modelConnectorId: zeroModelId,
        enabled: true,
        access: "administrators",
        defaultModel: null,
        defaultEffort: null,
      },
      randomUUID(),
    ),
  ).rejects.toThrow();

  // Even if a runtime was created before a manifest downgrade to capabilities: [], both openModelGateway and live requests fail closed!
  const preDowngradeTypes = installedConnectorTypes(
    new Map([["model-provider", () => modelConnectorAdapter(env)]]),
    new SystemPluginCatalog([
      baseModelDef,
      {
        ...zeroCapModelDef,
        data: { ...baseModelDef.data, title: fourLocales("Temporarily Enabled") },
      },
    ]),
  );
  const preDowngradeConnections = new HarnessModelConnections(
    new SystemConnectorRegistry(store, cipher, preDowngradeTypes),
  );
  const preDowngradeHarness = new HarnessRegistry(
    store,
    [
      {
        id: "connected-chat",
        name: "Connected Chat",
        deployment: "container",
        kind: "qwen-code",
        modelConnectorProtocol: "chat-completions",
        factory: {
          create: async () => {
            throw new Error("unused");
          },
        },
      },
    ],
    preDowngradeConnections,
  );
  await preDowngradeHarness.initialize();
  const preCreated = await preDowngradeHarness.create(
    admin,
    {
      profileId: "connected-chat",
      name: "Pre-Downgrade Runtime",
      modelConnectorId: zeroModelId,
      enabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const zeroRuntime = await preDowngradeHarness.require(admin, preCreated.receipt.runtimeId);

  // After manifest downgrade to capabilities: [], opening a gateway for zeroRuntime fails closed (409)!
  await expect(openModelGateway(modelConnections, zeroRuntime, admin.owner, "chat-completions")).rejects.toMatchObject({
    code: "authentication",
    status: 409,
  });

  // And an already-open gateway re-resolving against the downgraded manifest rejects requests (403) without hitting upstream!
  let downgraded = false;
  const preOpened = await openModelGateway(
    {
      forRuntime: (rt, owner, proto) =>
        downgraded
          ? modelConnections.forRuntime(rt, owner, proto)
          : preDowngradeConnections.forRuntime(rt, owner, proto),
    } as unknown as HarnessModelConnections,
    zeroRuntime,
    admin.owner,
    "chat-completions",
  );
  downgraded = true;
  cleanups.push(() => preOpened.close());
  const gatewayRes = await fetch(`${preOpened.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${preOpened.token}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "qwen-plus", messages: [{ role: "user", content: "ping" }] }),
  });
  expect(gatewayRes.status).toBe(403);
  expect(modelInferenceHits).toBe(0);

  // 2. Git capability consumers exclude & reject zeroGitId across catalog, workspace bindings, and project checkouts (while keeping controlGitId)!
  expect((await registry.listByCapability(admin, "git-workspace")).map((c) => c.id)).toEqual([controlGitId]);
  expect((await registry.listByCapability(admin, "project-git-checkout")).map((c) => c.id)).toEqual([controlGitId]);
  await expect(registry.resolveByCapability(admin, zeroGitId, "git-workspace")).rejects.toMatchObject({
    code: "invalidInput",
  });
  await expect(registry.resolveByCapability(admin, zeroGitId, "project-git-checkout")).rejects.toMatchObject({
    code: "invalidInput",
  });

  const workspaceDir = join(root, "project-ws");
  await mkdir(workspaceDir, { recursive: true });
  expect(spawnSync("git", ["init", "-q"], { cwd: workspaceDir }).status).toBe(0);
  expect(spawnSync("git", ["remote", "add", "origin", repoUrl], { cwd: workspaceDir }).status).toBe(0);
  const bindings = new GitWorkspaceBindings(
    store,
    cipher,
    registry,
    (dir) => dir.startsWith(root),
    (_record, token) => [["url.http://127.0.0.1:17683/panda-git/" + token + ".insteadOf", repoUrl]],
  );
  await expect(
    bindings.bind(admin, {
      connectorId: zeroGitId,
      workspace: workspaceDir,
      access: "read",
    }),
  ).rejects.toMatchObject({ code: "invalidInput" });
  expect(
    (await bindings.bind(admin, { connectorId: controlGitId, workspace: workspaceDir, access: "read" })).connectorId,
  ).toBe(controlGitId);

  const projectRoot = join(root, "demo-project");
  await mkdir(projectRoot, { recursive: true });
  const checkouts = new ProjectGitCheckouts(
    store,
    registry,
    bindings,
    () => true,
    async () => projectRoot,
    (dir) => dir.startsWith(root),
    new GitEndpointPolicy({}),
  );
  expect((await checkouts.catalog(admin, "demo")).connectors.map((c) => c.id)).toEqual([controlGitId]);
  await expect(
    checkouts.start(admin, "demo", {
      id: randomUUID(),
      connectorId: zeroGitId,
      access: "read",
    }),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

test("B4-04: community public-files allowlist stays sorted, unique, and covers all runtime modules under src/ and plugins/", async () => {
  const repoRoot = join(import.meta.dir, "../..");
  const raw = JSON.parse(await readFile(join(repoRoot, "release/community/public-files.json"), "utf8")) as string[];
  expect(raw).toEqual([...raw].sort());
  expect(new Set(raw).size).toBe(raw.length);
  expect(raw).toContain("src/server/object-storage/protocol-adapters.ts");
  expect(raw).toContain("tests/unit/b4-connector-storage-capabilities.test.ts");

  const approved = new Set(raw);
  const missingRuntimeFiles: string[] = [];
  for (const topDir of ["src", "plugins"]) {
    const entries = await readdir(join(repoRoot, topDir), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const relative = join(entry.parentPath, entry.name)
        .slice(repoRoot.length + 1)
        .replaceAll("\\", "/");
      if (!approved.has(relative)) missingRuntimeFiles.push(relative);
    }
  }
  expect(missingRuntimeFiles).toEqual([]);
});

test("B4-R2-01: read-only S3 with credential-rotation rotates keys to revision 2, uses new key on reopen browse, enforces idempotence/conflict, and blocks write/download/placement", async () => {
  const root = await tempRoot("panda-b4-r2-ro-rotate-");
  let expectedAccessKeyId = "roKeyV1";
  const observedAccessKeys: string[] = [];

  const mockS3 = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const auth = req.headers.get("authorization") ?? "";
      const match = /Credential=([^/]+)\//.exec(auth);
      const usedKey = match?.[1] ?? "";
      observedAccessKeys.push(usedKey);
      if (usedKey !== expectedAccessKeyId) {
        return new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 });
      }
      const url = new URL(req.url);
      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>rotatable-ro-bucket</Name>
  <Prefix></Prefix>
  <KeyCount>1</KeyCount>
  <MaxKeys>1000</MaxKeys>
  <IsTruncated>false</IsTruncated>
  <Contents>
    <Key>audit.log</Key>
    <LastModified>2026-12-12T01:00:00.000Z</LastModified>
    <ETag>"etag-1"</ETag>
    <Size>12</Size>
  </Contents>
</ListBucketResult>`;
        return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
      }
      return new Response(null, { status: 405 });
    },
  });
  cleanups.push(() => mockS3.stop(true));
  const s3Endpoint = `http://127.0.0.1:${mockS3.port}`;

  const s3Def = systemPluginCatalog().require("storage", "s3");
  const mountWithCaps = (caps: readonly string[]) => {
    const providers = installedStorageTypes(
      new SystemPluginCatalog([
        {
          ...s3Def,
          typeId: "s3-ro-rotatable",
          data: {
            ...s3Def.data,
            label: fourLocales("Rotatable Read-Only S3"),
            allowPathStyle: true,
            capabilities: caps,
          },
        },
      ]),
    );
    return createOriginalStorageFeature({
      stateRoot: root,
      providers,
      administrator: () => true,
      authenticationConfigured: () => true,
    });
  };

  // 1. Register under ["direct-registration", "browse", "credential-rotation"] (no "object-read-write", no "download").
  const id = randomUUID();
  const initialFeature = mountWithCaps(["direct-registration", "browse", "credential-rotation"]);
  await initialFeature.storage.registerConnection({
    id,
    name: "Rotatable Audit S3",
    provider: "s3-ro-rotatable",
    endpoint: s3Endpoint,
    bucket: "rotatable-ro-bucket",
    region: "us-east-1",
    forcePathStyle: true,
    accessKeyId: "roKeyV1",
    secretAccessKey: "roSecretV1",
  });

  // 2. Narrow to ["browse", "credential-rotation"] (even without direct-registration, existing connection browses & rotates!).
  const roRotateFeature = mountWithCaps(["browse", "credential-rotation"]);
  const beforeRow = (await roRotateFeature.storage.list())[0]!;
  expect(beforeRow.id).toBe(id);
  expect("credentialRevision" in beforeRow && beforeRow.credentialRevision).toBe(1);
  expect(connectionSupportsCapability(beforeRow, "credential-rotation", roRotateFeature.storage.providers)).toBe(true);
  expect(connectionSupportsCapability(beforeRow, "object-read-write", roRotateFeature.storage.providers)).toBe(false);
  expect(await roRotateFeature.storage.objectTarget(id)).toBeNull();

  // Verify initial browse uses roKeyV1.
  const initialSession = await roRotateFeature.storage.openBrowser(id, new AbortController().signal, {} as never);
  expect(initialSession).not.toBeNull();
  expect(initialSession?.download).toBeUndefined();
  expect((await initialSession!.list("", "", new AbortController().signal)).entries).toHaveLength(1);
  expect(observedAccessKeys).toEqual(["roKeyV1"]);

  // Rotate to roKeyV2 -> succeeds without object-read-write!
  const operationId = randomUUID();
  await roRotateFeature.storage.rotateObject({
    action: "rotate",
    id,
    operationId,
    credentialRevision: 1,
    credentials: { accessKeyId: "roKeyV2", secretAccessKey: "roSecretV2" },
  });

  // Duplicate retry with identical operationId, revision, and credentials is idempotent.
  await roRotateFeature.storage.rotateObject({
    action: "rotate",
    id,
    operationId,
    credentialRevision: 1,
    credentials: { accessKeyId: "roKeyV2", secretAccessKey: "roSecretV2" },
  });

  // Stale revision with a new operationId fails with storageConflict (409).
  await expect(
    roRotateFeature.storage.rotateObject({
      action: "rotate",
      id,
      operationId: randomUUID(),
      credentialRevision: 1,
      credentials: { accessKeyId: "roKeyV3", secretAccessKey: "roSecretV3" },
    }),
  ).rejects.toMatchObject({ code: "storageConflict" });

  // 3. Reopen feature from disk: revision is 2, browse uses roKeyV2, and write/download/placement remain strictly denied!
  expectedAccessKeyId = "roKeyV2";
  const reopened = mountWithCaps(["browse", "credential-rotation"]);
  const afterRow = (await reopened.storage.list())[0]!;
  expect("credentialRevision" in afterRow && afterRow.credentialRevision).toBe(2);
  expect(await reopened.storage.objectTarget(id)).toBeNull();
  await expect(
    reopened.configuration.save({
      action: "placement",
      revision: 0,
      operationId: randomUUID(),
      mode: "s3",
      kinds: ["image"],
      profileId: id,
    }),
  ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });

  const [browseRoute] = storageBrowserRoutes({
    storage: reopened.storage,
    authenticationConfigured: () => true,
    administrator: () => true,
  });
  const server = createServer((req, res) => {
    void browseRoute!.handler({
      req,
      res,
      url: new URL(req.url!, "http://127.0.0.1"),
      params: {},
      remoteAddress: "127.0.0.1",
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const browseOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const listAfterRotate = await fetch(`${browseOrigin}${storageBrowserApiPath}?connection=${id}`);
  expect(listAfterRotate.status).toBe(200);
  expect(observedAccessKeys.at(-1)).toBe("roKeyV2");
  const dlAfterRotate = await fetch(`${browseOrigin}${storageBrowserDownloadPath}?connection=${id}&file=audit.log`);
  expect(dlAfterRotate.status).toBe(403);

  // 4. Revoke credential-rotation (narrow to ["browse"]) -> UI and server both reject rotation immediately!
  const revokedRotation = mountWithCaps(["browse"]);
  const revokedRow = (await revokedRotation.storage.list())[0]!;
  expect("credentialRevision" in revokedRow ? revokedRow.credentialRevision : undefined).toBeUndefined();
  expect(connectionSupportsCapability(revokedRow, "credential-rotation", revokedRotation.storage.providers)).toBe(
    false,
  );
  await expect(
    revokedRotation.storage.rotateObject({
      action: "rotate",
      id,
      operationId: randomUUID(),
      credentialRevision: 2,
      credentials: { accessKeyId: "roKeyV4", secretAccessKey: "roSecretV4" },
    }),
  ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
});

test("B4-R2-02 & B4-R2-N1: registration eligibility gates direct and OAuth creation flows, and stored connection capabilities intersect with current catalog ceiling", async () => {
  const root = await tempRoot("panda-b4-r2-reg-n1-");
  const baseCatalog = systemPluginCatalog();
  const s3Def = baseCatalog.require("storage", "s3");
  const driveDef = baseCatalog.require("storage", "google-drive");

  const browseOnlyS3Def: SystemPluginDefinition = {
    ...s3Def,
    typeId: "legacy-s3-browse",
    order: 2,
    data: { ...s3Def.data, capabilities: ["browse"] },
  };
  const browseOnlyDriveDef: SystemPluginDefinition = {
    ...driveDef,
    typeId: "legacy-drive-browse",
    order: 3,
    data: { ...driveDef.data, capabilities: ["browse"] },
  };
  const mixedProviders = installedStorageTypes(
    new SystemPluginCatalog([s3Def, driveDef, browseOnlyS3Def, browseOnlyDriveDef]),
  );

  // B4-R2-02: Only providers declaring the registration capability matching registration.mode are registrable!
  expect(mixedProviders.map((d) => [d.id, isRegistrableStorageProvider(d)])).toEqual([
    ["s3", true],
    ["google-drive", true],
    ["legacy-s3-browse", false],
    ["legacy-drive-browse", false],
  ]);
  expect(mixedProviders.filter(isRegistrableStorageProvider).map((d) => d.id)).toEqual(["s3", "google-drive"]);

  const mixedFeature = createOriginalStorageFeature({
    stateRoot: root,
    providers: mixedProviders,
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  await expect(
    mixedFeature.storage.registerConnection({
      id: randomUUID(),
      name: "Should Reject Direct",
      provider: "legacy-s3-browse",
      bucket: "legacy-bucket",
      region: "us-east-1",
      accessKeyId: "ak",
      secretAccessKey: "sk",
    }),
  ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });
  await expect(
    mixedFeature.storage.beginOAuth(
      mixedProviders.find((d) => d.id === "legacy-drive-browse")!,
      {
        id: randomUUID(),
        name: "Should Reject OAuth",
        provider: "legacy-drive-browse",
        clientId: "demo.apps.googleusercontent.com",
        clientSecret: "secret",
      },
      "https://panda.example.test",
      "browser-session-1",
      new GoogleStorageConsent(mixedFeature.storage),
    ),
  ).rejects.toMatchObject({ code: "storageInvalidConfiguration" });

  // Also verify in-flight OAuth consent fails closed if oauth-consent is revoked before finish()!
  const activeGoogle = new GoogleStorageConsent(mixedFeature.storage);
  const authUrl = await mixedFeature.storage.beginOAuth(
    mixedProviders.find((d) => d.id === "google-drive")!,
    {
      id: randomUUID(),
      name: "In-flight Google",
      provider: "google-drive",
      clientId: "demo.apps.googleusercontent.com",
      clientSecret: "secret",
    },
    "https://panda.example.test",
    "browser-session-2",
    activeGoogle,
  );
  const stateParam = new URL(authUrl).searchParams.get("state")!;
  const revokedOAuthProviders = installedStorageTypes(
    new SystemPluginCatalog([{ ...driveDef, data: { ...driveDef.data, capabilities: ["browse"] } }]),
  );
  const revokedOAuthFeature = createOriginalStorageFeature({
    stateRoot: root,
    providers: revokedOAuthProviders,
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const revokedGoogle = new GoogleStorageConsent(revokedOAuthFeature.storage);
  const finishOutcome = await revokedGoogle.finish(
    new URLSearchParams({ state: stateParam, code: "authcode123" }),
    "panda.example.test",
    "browser-session-2",
  );
  expect(finishOutcome).toBe("failed");
  expect(await revokedOAuthFeature.storage.list()).toEqual([]);

  // B4-R2-N1: Custom adapter saving connection.capabilities on disk must be capped by current providerCatalog ceiling!
  const vaultDef: SystemPluginDefinition = {
    schemaVersion: 1,
    category: "storage",
    typeId: "webdav-vault",
    revision: 1,
    adapterId: "webdav-vault",
    order: 5,
    data: { label: fourLocales("WebDAV Vault"), icon: "folderOpen", scope: "registered" },
  };
  const makeVaultProviders = (caps: readonly ("direct-registration" | "browse" | "download")[]) =>
    installedStorageTypes(
      new SystemPluginCatalog([s3Def, ...(caps.length ? [vaultDef] : [])]),
      new Map([
        [
          "webdav-vault",
          (plugin) => ({
            id: plugin.typeId,
            adapter: "webdav-vault",
            label: plugin.data.label as StorageLocalizedText,
            icon: "folderOpen",
            capabilities: caps,
            registration: {
              mode: "custom-direct",
              fields: [{ id: "vaultUrl", label: fourLocales("URL"), kind: "url", required: true, maxLength: 512 }],
            },
          }),
        ],
      ]),
    );
  const vaultAdapter: StorageProtocolAdapter = {
    id: "webdav-vault",
    capabilities: ["direct-registration", "browse", "download"],
    async register({ type, input, save }) {
      const { id, name, field } = parseRegistrationFields(input);
      return save(
        {
          id,
          name,
          provider: type.id,
          account: new URL(field("vaultUrl", 512)).origin,
          capabilities: ["browse", "download"],
        },
        { token: "t1" },
      );
    },
    async openBrowser({ connection }) {
      return {
        name: connection.name,
        provider: connection.provider,
        async list() {
          return {
            location: "account" in connection ? connection.account : "",
            path: [],
            parent: "",
            next: "",
            entries: [{ kind: "file", id: "f1", name: "a.txt", bytes: 1, download: true }],
          };
        },
        async download() {
          return { name: "a.txt", response: new Response("a"), signal: new AbortController().signal };
        },
      };
    },
  };

  const fullVaultProviders = makeVaultProviders(["direct-registration", "browse", "download"]);
  const fullVault = createOriginalStorageFeature({
    stateRoot: root,
    providers: fullVaultProviders,
    protocolAdapters: new Map([["webdav-vault", vaultAdapter]]),
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const vaultId = randomUUID();
  await fullVault.storage.registerConnection({
    id: vaultId,
    name: "Snapshot Vault",
    provider: "webdav-vault",
    vaultUrl: "https://vault.example.test",
  });

  // 1. Active ["direct-registration", "browse", "download"]: both browse & download enabled on client & server.
  const rowFull = (await fullVault.storage.list()).find((c) => c.id === vaultId)!;
  expect(rowFull.capabilities).toEqual(["browse", "download"]);
  expect(connectionSupportsCapability(rowFull, "browse", fullVaultProviders)).toBe(true);
  expect(connectionSupportsCapability(rowFull, "download", fullVaultProviders)).toBe(true);

  // 2. Narrowed catalog ["browse"]: connection.capabilities still has "download", but both client & server cap it to false!
  const narrowedVaultProviders = makeVaultProviders(["browse"]);
  const narrowedVault = createOriginalStorageFeature({
    stateRoot: root,
    providers: narrowedVaultProviders,
    protocolAdapters: new Map([["webdav-vault", vaultAdapter]]),
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const rowNarrowed = (await narrowedVault.storage.list()).find((c) => c.id === vaultId)!;
  expect(connectionSupportsCapability(rowNarrowed, "browse", narrowedVaultProviders)).toBe(true);
  expect(connectionSupportsCapability(rowNarrowed, "download", narrowedVaultProviders)).toBe(false);
  const narrowedSession = await narrowedVault.storage.openBrowser(vaultId, new AbortController().signal, {} as never);
  expect(narrowedSession).not.toBeNull();
  expect(narrowedSession?.download).toBeUndefined();

  // 3. Removed catalog (provider absent): connection.capabilities has ["browse", "download"], both client & server return false!
  const removedVaultProviders = makeVaultProviders([]);
  const removedVault = createOriginalStorageFeature({
    stateRoot: root,
    providers: removedVaultProviders,
    protocolAdapters: new Map([["webdav-vault", vaultAdapter]]),
    administrator: () => true,
    authenticationConfigured: () => true,
  });
  const rowRemoved = (await removedVault.storage.list()).find((c) => c.id === vaultId)!;
  expect(connectionSupportsCapability(rowRemoved, "browse", removedVaultProviders)).toBe(false);
  expect(connectionSupportsCapability(rowRemoved, "download", removedVaultProviders)).toBe(false);
  expect(await removedVault.storage.openBrowser(vaultId, new AbortController().signal, {} as never)).toBeNull();
});

test("B4 connector capability orthogonality: Git connector declaring only project-git-checkout works for project checkouts while rejecting standalone workspace bindings", async () => {
  const root = await tempRoot("panda-b4-git-checkout-only-");
  const store = new SQLiteHarnessMetadata(join(root, "git.sqlite"));
  cleanups.push(() => store.close());

  const baseGitDef = systemPluginCatalog().require("connector", "git-repository");
  const checkoutOnlyGitDef: SystemPluginDefinition = {
    ...baseGitDef,
    typeId: "project-checkout-only-git",
    order: 2,
    data: {
      ...baseGitDef.data,
      title: fourLocales("Project Checkout Only Git"),
      capabilities: ["project-git-checkout"],
    },
  };
  const types = installedConnectorTypes(
    new Map([["git-repository", () => gitConnectorAdapter({}, async () => {})]]),
    new SystemPluginCatalog([checkoutOnlyGitDef]),
  );
  expect(types[0]?.view.capabilities).toEqual(["project-git-checkout"]);

  const cipher = new CredentialCipher({ load: async () => ({ id: "k3", bytes: Buffer.alloc(32, 37) }) });
  const registry = new SystemConnectorRegistry(store, cipher, types);
  const connectorId = randomUUID();
  const repoUrl = "https://github.com/example-org/checkout-only.git";
  const saved = await registry.save(admin, {
    id: connectorId,
    typeId: "project-checkout-only-git",
    revision: 0,
    name: "Project Checkout Repo",
    enabled: true,
    settings: { repository: repoUrl, method: "https", username: "oauth2" },
    credentials: { token: "checkout-token" },
  });
  await registry.test(admin, connectorId, saved.revision);

  const projectRoot = join(root, "proj-1");
  const checkoutDir = join(projectRoot, "code/checkout-only");
  await mkdir(checkoutDir, { recursive: true });
  expect(spawnSync("git", ["init", "-q"], { cwd: checkoutDir }).status).toBe(0);
  expect(spawnSync("git", ["remote", "add", "origin", repoUrl], { cwd: checkoutDir }).status).toBe(0);

  const bindings = new GitWorkspaceBindings(
    store,
    cipher,
    registry,
    (dir) => dir.startsWith(root),
    (_record, token) => [["url.http://127.0.0.1:17683/panda-git/" + token + ".insteadOf", repoUrl]],
    async (projectId, workspace, relativePath) =>
      projectId === "proj-1" && workspace === join(projectRoot, relativePath),
  );

  // Standalone workspace bind (without project context) requires "git-workspace" -> rejected!
  await expect(bindings.bind(admin, { connectorId, workspace: checkoutDir, access: "read" })).rejects.toMatchObject({
    code: "invalidInput",
  });

  // Project-scoped checkout bind (with project context) requires "project-git-checkout" -> succeeds & stays reusable!
  const projectBound = await bindings.bind(
    admin,
    { connectorId, workspace: checkoutDir, access: "read" },
    { id: "proj-1", relativePath: "code/checkout-only" },
  );
  expect(projectBound.projectId).toBe("proj-1");
  expect((await bindings.reusable(admin, projectBound.id)).id).toBe(projectBound.id);
});

test("B4 legacy browser honors explicit S3 limits and keeps standalone legacy profiles readable", async () => {
  const stateRoot = await tempRoot("panda-legacy-capabilities-");
  const options = { stateRoot, administrator: () => true, authenticationConfigured: () => true };
  const legacy = createOriginalStorageFeature({ ...options, providers: [] });
  await legacy.configuration.save({
    action: "configure",
    mode: "local",
    kinds: [],
    revision: 0,
    operationId: randomUUID(),
    profile: {
      label: "Archive",
      bucket: "example-bucket",
      endpoint: "https://s3.example.test",
      region: "us-east-1",
      prefix: "",
      forcePathStyle: false,
      credentials: { accessKeyId: "demo", secretAccessKey: "demo-key" },
    },
  });
  const [record] = await legacy.storage.list();
  const open = (storage: typeof legacy.storage) =>
    storage.openBrowser(record!.id, new AbortController().signal, {} as never);
  expect((await open(legacy.storage))?.download).toBeFunction();
  const descriptor = installedStorageTypes().find((entry) => entry.id === "s3")!;
  const restricted = createOriginalStorageFeature({
    ...options,
    providers: [{ ...descriptor, capabilities: ["browse"] }],
  });
  expect((await open(restricted.storage))?.download).toBeUndefined();
  const closed = createOriginalStorageFeature({
    ...options,
    providers: [{ ...descriptor, capabilities: ["direct-registration"] }],
  });
  expect(await open(closed.storage)).toBeNull();
  expect(await closed.storage.browseConnection(record!.id)).toBeNull();
  expect(connectionSupportsCapability({ ...record!, id: "invalid" }, "browse", [])).toBe(false);
});

test("B4 rejects a descriptor exceeding its actual protocol and strips unsupported folder actions", async () => {
  const stateRoot = await tempRoot("panda-protocol-ceiling-");
  const descriptor = installedStorageTypes().find((entry) => entry.id === "s3")!;
  const adapter: StorageProtocolAdapter = {
    id: "archive",
    capabilities: ["browse"],
    async openBrowser() {
      return null;
    },
  };
  expect(() =>
    createOriginalStorageFeature({
      stateRoot,
      administrator: () => true,
      authenticationConfigured: () => true,
      providers: [{ ...descriptor, adapter: adapter.id, capabilities: ["browse", "download"] }],
      protocolAdapters: new Map([[adapter.id, adapter]]),
    }),
  ).toThrow();
  const session = enforceBrowserSessionCapabilities(
    {
      name: "Example",
      provider: "archive",
      async list() {
        return {
          location: "",
          path: [],
          parent: "",
          next: "",
          entries: [{ kind: "folder", id: "a", name: "a", download: true, openUrl: "https://example.test" }],
        };
      },
    },
    { allowDownload: false, allowExternalLinks: false },
  );
  expect((await session.list("", "", new AbortController().signal)).entries).toEqual([
    { kind: "folder", id: "a", name: "a" },
  ]);
});
