import { createProjectMembers } from "./projects/project-members.js";
import { MemoryMaterialStore } from "./project-memory/materials.js";
import { createHarnessFeature } from "./harness/feature.js";
import { applicationRuntimes } from "./harness/application.js";
import { LocalTextIndex } from "./search/providers/local.js";
import { harnessMemoryModels } from "./project-memory/model-review.js";
import type { ApplicationRuntimePort } from "./engines/application-tools/runtime-port.js";
import { mediaBrokerClient, readMediaBrokerToken } from "./creation/integration/media-executors/broker.js";
import { CreationMediaJobs } from "./creation/integration/media-executors/jobs.js";
import { creationMediaExecutorRoutes } from "./creation/integration/media-executors/routes.js";
import { reportDiagnostic } from "../shared/diagnostics.js";
import { PERSONAL_CONTENT_SCOPE } from "../shared/creative/scope.js";
import { applicationRuntimeRoutes } from "./engines/application-tools/runtime-routes.js";
import { createCodexApplicationEngine } from "./engines/application-tools/codex.js";
import { createOriginalStorageFeature } from "./object-storage/feature.js";
import { EngineImages } from "./workspace/engine-images.js";
import { engineImageRoutes } from "./http/engine-image-routes.js";
import { isApplicationSession } from "./engines/application-tools/sessions.js";
import { upgradeSystemGadgetLayout } from "../gadget/system/layout.js";
import { createApplicationContent } from "./application/content.js";
import { creationNotificationSource } from "./creation/integration/notification-source.js";
import { NotificationCenter } from "./notifications/center.js";
import { notificationRoutes } from "./notifications/routes.js";
import { storageBrowserId } from "../shared/workspace-tools/storage-browser.js";
import { remoteConnectionRoutes } from "./remote-terminal/routes.js";
import { RemoteRegistry } from "./remote-terminal/registry.js";
import { RemoteHostKeyProbe } from "./remote-terminal/host-key.js";
import { RemoteTerminalSessions } from "./remote-terminal/sessions.js";
import { createApplicationAuthentication } from "./application/authentication.js";
import { createApplicationProjects } from "./application/projects.js";
import { createApplicationExtensions } from "./application/extensions.js";
import { createApplicationDocuments } from "./application/documents.js";
import { createApplicationPublication } from "./application/publication.js";
import {
  startApplicationBackground,
  startApplicationIngress,
  drainApplicationBackground,
  closeApplicationStorage,
} from "./application/lifecycle.js";
import { registerSystemGadgets } from "../gadget/system/server.js";
import { createGadgetFeature } from "./gadget/feature.js";
import { systemGadgetPorts } from "../gadget/system/integration.js";
import { databaseConfigurationSummary } from "./database/config.js";
import { drainCatalogUpdates } from "./projects/publish.js";
import { createConfiguredBotFeature } from "./bots/configured-feature.js";
import { createBotFeature } from "./bots/feature.js";
import { bootstrapApplicationDatabase } from "./database/bootstrap.js";
import { createDatabaseReadiness } from "./database/health.js";
import { createDatabaseManagementFeature, databaseAdministratorAllowlist } from "./database/management/feature.js";
import { createMySQLRuntimeStores } from "./database/runtime-stores.js";
import { CliError } from "../shared/cli/contracts.js";
import { harnessId } from "../shared/harness/presentation.js";
import { createCliFeature } from "./cli/integration/feature.js";
import { cliDiscoveryCommands } from "./cli/integration/discovery.js";
import { cliLibraryCommands } from "./cli/integration/library.js";
import { cliJobCommands } from "./cli/integration/jobs.js";
import { cliSessionCommands } from "./cli/integration/sessions.js";
import { cliIngestion } from "./cli/integration/ingestion.js";
import { DocumentSourceReader } from "./documents/source-reader.js";
import { cliProjectCommands } from "./cli/integration/projects.js";
import { cliUploadCommands, cliExportBundles } from "./cli/integration/uploads.js";
import { cliWorkspaceCommands } from "./cli/integration/workspace.js";
import { cliDocumentCommands } from "./cli/integration/documents.js";
import { cliAdministrationCommands } from "./cli/integration/administration.js";
import { cliDeliveryCommands } from "./cli/integration/delivery.js";
import { createSessionDiscovery } from "./conversation/discovery.js";
import { readHarnessSourcePage } from "./harness/source-history.js";
import type { SessionSummary } from "../shared/engine/types.js";
import { cliContentCommands } from "./cli/integration/content.js";
import { createInterfaceAssets } from "./http/interface-assets.js";
import { creativeAssetRoutes } from "./creative/assets/routes.js";
import { contentSourceRoutes } from "./content-sources/routes.js";
import { closeCreativeText } from "./creative/assets/projection.js";
import { personalCopyRoute } from "./creative/copy.js";
import { INSTALL_ASSETS } from "../shared/install-assets.js";
import { createBrowserWire } from "./bridge/browser-wire.js";
import { readClusterConfig } from "./cluster/config.js";
import { createClusterWorker } from "./cluster/worker.js";
import { SUPPORTED_LOCALES } from "../shared/i18n/locale-policy.js";
import { isRecord } from "../shared/records.js";
import { errorMessage, errorStatus } from "./../shared/errors.js";
import { installBrowserConnections } from "./bridge/browser-connections.js";
import { terminalSocketPath } from "./terminal/relay.js";
import { createBrowserEngine } from "./bridge/browser-engine.js";
import { createEngineNotifications } from "./bridge/engine-notifications.js";
import { accountRoutes } from "./http/account-routes.js";
import { assetsRoutes } from "./http/assets-routes.js";
import { bridgeRoutes } from "./http/bridge-routes.js";
import { withRequestErrors } from "./http/request-handler.js";
import { workspaceRoutes } from "./http/workspace-routes.js";
import type { EngineEnvelope } from "../shared/engine/contracts.js";
import { createInstalledEngine } from "./engines/installed.js";
import { nativeProcessLaunchSocket, nativeProcessScratch, nativeProcessSocket } from "./engines/native-process.js";
import { CREATION_STYLES } from "../shared/template-previews/assets.js";
import {
  KNOWLEDGE_STYLES,
  CLI_STYLES,
  BOT_STYLES,
  DATABASE_STYLES,
  ORIGINAL_STORAGE_STYLES,
  GADGET_STYLES,
  GADGET_RUNTIME_ASSETS,
} from "../shared/interface-assets.js";

/**
 * HTTP/WS composition root. Authenticate before routing workspace operations.
 * Shared mode attaches to the host daemon without owning its process lifetime;
 * shutdown closes this service's clients and workers, never the shared daemon.
 * Persistent application metadata, model state and workspace files have distinct
 * storage owners; do not clear one as a shortcut for resetting another.
 */
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, resolve, join } from "node:path";
import { WebSocket } from "ws";
import { rpcErrorPayload } from "../shared/bridge-errors.js";
import { sharedWorkspaceAllowed, memberApiAllowed } from "./auth/users/access.js";
import { resolvePublicAsset, unauthorizedResponse } from "./auth/security.js";
import { resolveAppServerConnection } from "./bridge/app-server-connection.js";
import { assertStartupAuth, config } from "./config.js";
import { respondJson } from "./http/respond.js";
import { createRouter } from "./http/router.js";
import { serveStaticAsset } from "./http/static-assets.js";
import { createAccountIdentityLoader, resolveAccountIdentity } from "./misc/profile.js";
import { ProjectVisibilityStore } from "./misc/project-visibility.js";
import { projectDocumentPreviewRoutes } from "./documents/preview/routes.js";
import { documentTemplateCreationRoutes } from "./templates/integration/document-creation-routes.js";
import { sourceThemeRoutes } from "./plugins/integration/source-theme-routes.js";
import { serveOAuthCallback } from "./connections/integration/callback-page.js";
import { publicationOwner } from "./connections/integration/identity.js";
import { DocumentError } from "./documents/errors.js";
import { ProjectDirectoryPolicy } from "./projects/directory-policy.js";
import { ReviewDiffStore } from "./review/state.js";
import { createLocalImagePresenter } from "./workspace/image-presentation.js";
import { createImageThumbnailCache } from "./workspace/image-thumbnails.js";
import { createOssAttachmentStorage, readOssAttachmentConfig } from "./workspace/oss-attachments.js";

const mediaSocket = process.env.PANDA_FORCE_MEDIA_EXECUTOR_SOCKET,
  mediaTokenFile = process.env.PANDA_FORCE_MEDIA_EXECUTOR_TOKEN_FILE;
if (Boolean(mediaSocket) !== Boolean(mediaTokenFile))
  throw new Error("The media worker requires both its private socket and token file");
// Keep the selected backend across reconnects so another writer cannot take over shared sessions.
const appServerConnection = resolveAppServerConnection(process.env, config.homeDir);
const harnessSocket = appServerConnection.mode === "shared" ? nativeProcessSocket() : nativeProcessLaunchSocket();
const harnessProcessRoot = harnessSocket ? await nativeProcessScratch() : undefined;
const harnessScratchRoot = harnessProcessRoot ?? join(config.stateRoot, "harness");

const initialDatabaseChoice =
  !existsSync(config.projectCatalogPath) &&
  !existsSync(join(config.stateRoot, "data", "documents.sqlite")) &&
  !existsSync(join(config.stateRoot, "data", "bot-tasks.sqlite"));
const applicationDatabase = await bootstrapApplicationDatabase(config.stateRoot, {
  initialChoiceRequired: initialDatabaseChoice,
  host: config.host,
  port: config.port,
  publicDir: config.publicDir,
  projectVisibilityPath: config.projectVisibilityPath,
});
const runtimeStores = applicationDatabase.sql
  ? await createMySQLRuntimeStores(applicationDatabase.sql, { stateRoot: config.stateRoot, homeDir: config.homeDir })
  : null;
const databaseReady = createDatabaseReadiness(applicationDatabase.sql);
const attachmentStorage = createOssAttachmentStorage(readOssAttachmentConfig());
const imageThumbnail = createImageThumbnailCache();
const {
  host,
  port,
  localhostOnly,
  appRoot,
  publicDir,
  homeDir,
  projectless,
  defaultCwd,
  browseRoots,
  attachmentRoot,
  imageRoots,
  fileRoots,
  reviewRoots,
} = config;
const { authState, localAccountFeature, passwordAuth, resolveOwner } = await createApplicationAuthentication(
  config,
  runtimeStores,
  assertStartupAuth,
);
const engineImages = new EngineImages(
  join(config.stateRoot, "cache", "viewed-images"),
  [...imageRoots, ...(config.allowExternalDirectories ? ["/dev/shm"] : [])],
  (method, params) => request(method, params),
  Date.now,
  authState.secret ?? undefined,
);
const presentLocalImages = createLocalImagePresenter({
  cwd: defaultCwd,
  home: homeDir,
  allowedRoots: imageRoots,
  engineReference: (path: unknown, id: unknown) => engineImages.reference(path, id),
});
function presentBrowserData<T>(value: T): T {
  return presentLocalImages(attachmentStorage ? attachmentStorage.present(value) : value);
}

const clusterConfig = readClusterConfig();
if (clusterConfig?.role === "gateway") throw new Error("Start gateways with bun run start");
if (clusterConfig && appServerConnection.mode !== "isolated")
  throw new Error("Cluster workers require an isolated engine so ownership loss can stop the writer");
const cluster = clusterConfig
  ? await createClusterWorker(clusterConfig, () => process.kill(process.pid, "SIGTERM"))
  : null;

console.info(
  "[PandaForce] Native engine connection",
  JSON.stringify({ mode: appServerConnection.mode, cwd: defaultCwd }),
);
const projectVisibility =
  runtimeStores?.visibility ?? new ProjectVisibilityStore(config.projectVisibilityPath, homeDir);
const projects = createApplicationProjects(config, applicationDatabase.sql, runtimeStores);
const projectCatalog = projects.catalog,
  documentStorage = projects.storage;
const directoryPolicy = new ProjectDirectoryPolicy(config.projectWorkspaceRoot, config.allowExternalDirectories);
const extensions = await createApplicationExtensions(config, runtimeStores, resolveOwner);
const {
  pluginFeature,
  skillFeature,
  packageSourceFeature,
  portableTemplateFeature,
  nativeThemeFeature,
  nativeSlidesFeature,
  skillWorkspaceFeature,
  templateCatalogFeature,
  nativeSampleFeature,
  templatePreviewFeature,
} = extensions;
const originalStorageAdministrators = new Set(
  (process.env.PANDA_FORCE_STORAGE_ADMINISTRATORS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const originalStorage = createOriginalStorageFeature({
  stateRoot: config.stateRoot,
  contentRoot: config.documentContentRoot,
  privateParent: process.env.PANDA_FORCE_ORIGINAL_STORAGE_PARENT,
  authenticationConfigured: () => config.authMode !== "none" && authState.browserPasswordConfigured(),
  administrator: (context) =>
    sharedWorkspaceAllowed(context.req) &&
    (!!authState.administrator || originalStorageAdministrators.has(publicationOwner(authState, context))),
});
let searchChanged: (project: string, owner?: string) => void = () => {};
const documents = await createApplicationDocuments(
  config,
  projects,
  extensions,
  resolveOwner,
  appServerConnection.mode === "shared",
  () => (authState.administrator ? publicationOwner(authState, {}) : null),
  (project, owner) => searchChanged(project, owner),
  originalStorage,
);
const {
  documentFeature,
  fileDocuments,
  contentAccess,
  projectWorkspaces,
  scopedDocuments,
  requireDocumentProject,
  requireFileDocumentProject,
} = documents;
const { editorialFeature, publishingFeature, siteBuildFeature, sitePublicationFeature, startDelivery } =
  await createApplicationPublication(config, projects, documents, extensions, resolveOwner, () => applicationRuntime);
const browserWire = createBrowserWire();
const clients = new Set<WebSocket>();
const sseClients = new Set<ServerResponse>();
const pendingEngineRequests = new Map<number | string, EngineEnvelope>();
let shuttingDown = false;
let shutdownExitCode = 0;
let httpClosed = false;
let finishingShutdown = false;
let backgroundStopped = false;
let activeHttpRequests = 0;
const reviewDiffs = new ReviewDiffStore();
const installedEngine = createInstalledEngine({
  id: config.engineId,
  connection: appServerConnection,
  autoContinueAfterOverload: config.autoContinueAfterOverload,
  defaultCwd,
  home: homeDir,
  version: config.version,
  sessionsRoot: config.defaultCodexSessionsRoot,
  reviewDiffs,
  isShuttingDown: () => shuttingDown,
  authorize: () => cluster?.assertOwner(),
  broadcast,
});
const {
  driver: engineDriver,
  history: threadHub,
  goals: goalStore,
  recovery: autoContinueRecovery,
  recoverQueue: recoverMessageQueue,
} = installedEngine;
const projectMemoryText = new LocalTextIndex(
  join(config.stateRoot, "harness", "memory-index"),
  join(config.appRoot, "src", "server", "search", "worker-entry.ts"),
);
const projectMemoryConnection = process.env.PANDA_FORCE_PROJECT_MEMORY_SEARCH_CONNECTION?.trim();
const harnessFeature = await createHarnessFeature({
  stateRoot: config.stateRoot,
  sharedCodex: appServerConnection.mode === "shared",
  defaultCwd,
  browseRoots,
  driver: engineDriver,
  nativeHistory: threadHub,
  metadata: runtimeStores?.harness,
  materials: () => conversationMaterials,
  remoteMaterial: attachmentStorage ? (url) => attachmentStorage.readOriginalUrl(url) : undefined,
  directoryPolicy,
  owner: resolveOwner,
  project: async (owner, project) => {
    await contentAccess.require(owner, project, "contribute");
    return projectWorkspaces.ensure(project);
  },
  authorizeProject: async (owner, project, access = "read") => {
    if (project !== "personal") await projectCatalog.project(project);
    await contentAccess.require(owner, project, access);
  },
  memoryMaterials: new MemoryMaterialStore(join(config.stateRoot, "data", "memory-package-materials"), (owner) =>
    scopedDocuments(owner, "read"),
  ),
  memoryCopyDestination: async (owner, project, kind) => {
    if (kind === "document") await requireFileDocumentProject(project);
    return scopedDocuments(owner, "contribute");
  },
  memoryPackageStorage: {
    memoryPackagesEnabled: () =>
      config.authMode !== "none" && authState.browserPasswordConfigured()
        ? originalStorage.configuration.memoryPackagesEnabled()
        : Promise.resolve(false),
    memoryPackageTarget: () =>
      config.authMode !== "none" && authState.browserPasswordConfigured()
        ? originalStorage.configuration.memoryPackageTarget()
        : Promise.resolve(null),
    client: (profileId, digest) => originalStorage.configuration.client(profileId, digest),
  },
  memorySearch: {
    local: projectMemoryText,
    external: projectMemoryConnection,
    resolveExternal: (id: string) => searchFeature.projectMemoryText(id, projectMemoryText),
  },
  memoryModels: harnessMemoryModels((): ApplicationRuntimePort => applicationRuntime, {
    connection: appServerConnection,
    scratchRoot: join(harnessScratchRoot, "memory"),
    version: config.version,
    engineId: engineDriver.descriptor.id,
  }),
  sessionMembership: async (id) => projectCatalog.sessionMembership(id),
  bindSession: async (project, session) => {
    const snapshot = await projectCatalog.bindSession(project, session);
    broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) });
  },
});
const applicationRuntime: ApplicationRuntimePort = applicationRuntimes({
  registry: harnessFeature.registry,
  scratchRoot: join(harnessScratchRoot, "catalog"),
  hostWorkspace: harnessFeature.hostCatalogWorkspace,
  principal: (owner) =>
    localAccountFeature?.accounts.runtimePrincipal(owner) ?? Promise.resolve({ owner, administrator: true }),
  codex: (selection, directory, purpose) =>
    createCodexApplicationEngine({
      connection: appServerConnection,
      scratchDirectory: directory,
      version: config.version,
      purpose,
      model: selection.model || undefined,
      effort: selection.effort ?? "",
      timeoutMs: purpose === "creation" ? 600000 : 180000,
    }),
});
const configuredTerminalSocket = process.env.PANDA_FORCE_TERMINAL_SOCKET,
  terminalSocket = configuredTerminalSocket ? terminalSocketPath(configuredTerminalSocket) : undefined;
const creationMediaExecutors =
  mediaSocket && mediaTokenFile
    ? mediaBrokerClient(mediaSocket, () => readMediaBrokerToken(mediaTokenFile))
    : undefined;
const creationMediaJobs = creationMediaExecutors
  ? new CreationMediaJobs(join(config.stateRoot, "creation-media", "rendering"), creationMediaExecutors)
  : undefined;
const {
  creationFeature,
  personalContent,
  readOriginalSources,
  knowledgeFeature,
  searchFeature,
  closeMaterialText,
  chatContext,
  conversationMaterials,
} = await createApplicationContent(
  config,
  runtimeStores,
  documents,
  projects,
  extensions,
  resolveOwner,
  appServerConnection,
  () => installedEngine.request("model/list", {}),
  (context, allowlist) =>
    sharedWorkspaceAllowed(context.req) &&
    (!!authState.administrator || allowlist.includes(publicationOwner(authState, context))),
  (project, owner) => searchChanged(project, owner),
  () => (authState.administrator ? publicationOwner(authState, {}) : null),
  applicationRuntime,
  creationMediaExecutors,
  creationMediaJobs,
);
harnessFeature.startProjectMemory();
const authorizeCliProject = async (owner: string, project: string) => {
  if (owner !== publicationOwner(authState, {})) throw new DocumentError("notFound", 404);
  if (project !== "personal") await projectCatalog.project(project);
  await contentAccess.require(owner, project, "read");
};
const botOptions = {
  stateRoot: config.stateRoot,
  version: config.version,
  connection: appServerConnection,
  owner: resolveOwner,
  chatContext,
  runtimes: applicationRuntime,
};
const botFeature = runtimeStores
  ? {
      ...createBotFeature({ ...botOptions, store: runtimeStores.bots }),
      storageSummary: databaseConfigurationSummary(applicationDatabase.config),
    }
  : await createConfiguredBotFeature(botOptions);
const gadgetFeature = await createGadgetFeature({
  stateRoot: config.stateRoot,
  upgradeLayout: upgradeSystemGadgetLayout,
  store: runtimeStores?.gadgets,
  owner: resolveOwner,
  modules: process.env.PANDA_FORCE_GADGET_MODULES ? JSON.parse(process.env.PANDA_FORCE_GADGET_MODULES) : [],
  register: (registry) =>
    registerSystemGadgets(
      registry,
      systemGadgetPorts({
        snapshot: () => projectCatalog.snapshot(),
        sessions: () => request("thread/list", { limit: 20 }),
        visible: (session) => directoryPolicy.remember(session),
        projectAccess: (owner, id) => contentAccess.require(owner, id, "read").then(() => {}),
        skills: templateCatalogFeature.catalog,
        bots: (owner) => botFeature.gadgetSummary(owner),
      }),
    ),
});
const databaseAdministrators = databaseAdministratorAllowlist();
const databaseManagement = createDatabaseManagementFeature({
  stateRoot: config.stateRoot,
  current: applicationDatabase.config,
  bot: botFeature.storageSummary,
  initialChoiceRequired: initialDatabaseChoice,
  owner: resolveOwner,
  administrator: (context) =>
    sharedWorkspaceAllowed(context.req) &&
    (!!authState.administrator || databaseAdministrators.has(publicationOwner(authState, context))),
  requestRestart:
    process.env.PANDA_FORCE_MANAGED_RESTART === "1" && !clusterConfig
      ? () => {
          shutdownExitCode = 75;
          shutdown();
        }
      : undefined,
});
directoryPolicy.protectSessions((id, session) => botFeature.isSession(id) || isApplicationSession(id, session));
function ownsApplicationWorkspace() {
  if (shuttingDown) return false;
  try {
    cluster?.assertOwner();
    return true;
  } catch {
    return false;
  }
}
async function applicationReady() {
  return ownsApplicationWorkspace() && engineDriver.connected && (await databaseReady());
}
async function cliProjectAccess(owner: string, project: string, write = false) {
  await authorizeCliProject(owner, project);
  if (write) await contentAccess.require(owner, project, "contribute");
}
function cliDocuments(owner: string, project: string, write = false) {
  return project === "personal"
    ? personalContent.forOwner(owner).then(({ documents }) => documents)
    : Promise.resolve(scopedDocuments(owner, write ? "contribute" : "read"));
}
const cliAssetReader = (owner: string, project: string) =>
  project === "personal" ? personalContent.readCreations(owner) : scopedDocuments(owner, "read").creations;
const cliCreationService = async (owner: string, project: string) =>
  project === "personal" ? (await personalContent.forOwner(owner)).creation?.cliService : creationFeature.service;
const cliPrincipal = async (owner: string) =>
  (await localAccountFeature?.accounts.runtimePrincipal(owner)) ?? { owner, administrator: true };
const cliNativeRead = async (id: string) => {
  const thread = await threadHub.getThreadMetadata(id);
  if (!directoryPolicy.remember(thread)) throw new DocumentError("notFound", 404);
  return thread as SessionSummary;
};
const cliNativeDiscovery = createSessionDiscovery({
  request: async (method, input) => directoryPolicy.list(method, await request(method, input), cliNativeRead),
});
const cliWorkspace = cliWorkspaceCommands({
  authorize: authorizeCliProject,
  workspace: async (id) => {
    const project = await projectCatalog.project(id);
    if (project.workspace?.state !== "ready") throw new CliError("notReady", 409);
    return project.workspace.path;
  },
  roots: fileRoots,
});
const authorizeCliAdmin = async (owner: string) => {
  await authorizeCliProject(owner, "personal");
  if (!authState.administrator || !(await cliPrincipal(owner)).administrator) throw new CliError("forbidden", 403);
};
const cliFeature = createCliFeature({
  database: runtimeStores?.cli,
  stateRoot: config.stateRoot,
  owner: resolveOwner,
  authorize: authorizeCliProject,
  commands: {
    ...cliContentCommands({
      authorize: authorizeCliProject,
      media: {
        service: creationMediaExecutors,
        administrator: (owner) => !!authState.administrator && owner === publicationOwner(authState, {}),
      },
      memory: harnessFeature.projectMemory,
      originals: readOriginalSources,
      documents: async (owner, project) =>
        project === "personal" ? (await personalContent.forOwner(owner)).documents : scopedDocuments(owner, "read"),
      knowledge: knowledgeFeature.service,
      records: knowledgeFeature.records,
      search: (owner, input, signal) => searchFeature.query(owner, input, signal),
      searchStatus: (owner, project) => searchFeature.status(owner, project),
    }),
    exportBundle: cliExportBundles({
      authorize: authorizeCliAdmin,
      skills: skillFeature.catalog,
      templates: portableTemplateFeature.inspection,
    }),
    upload: cliUploadCommands({
      authorize: async (owner, project, administrative) => {
        await authorizeCliProject(owner, project);
        if (administrative) await authorizeCliAdmin(owner);
        else await contentAccess.require(owner, project, "contribute");
      },
      assets: async (owner, project) =>
        project === "personal"
          ? (await personalContent.forOwner(owner)).documents.creations
          : scopedDocuments(owner, "contribute").creations,
      skills: skillFeature.catalog,
      templates: portableTemplateFeature.installation,
    }),
    workspaceDownload: cliWorkspace.download,
    artifact: async (owner, project, id, version, signal) => {
      await authorizeCliProject(owner, project);
      const reader = cliAssetReader(owner, project);
      const asset = await reader.describe(project, id, signal);
      if (asset.state !== "saved") throw new CliError("notFound", 404);
      if (asset.version !== version) throw new CliError("conflict", 409);
      const original = await reader.resource(project, id, { version, signal });
      if (original.asset.state !== "saved") throw new CliError("notFound", 404);
      if (!original.bytes) throw new CliError("unavailable", 503);
      return { bytes: original.bytes, sha256: original.asset.source.digest };
    },
    application: cliDiscoveryCommands(
      {
        version: config.version,
        ready: applicationReady,
        requireOwner: (owner) => authorizeCliProject(owner, "personal"),
        projects: async () => (await projectCatalog.snapshot()).projects,
        revision: async () => (await projectCatalog.snapshot()).revision,
        project: async (id) => projectCatalog.project(id),
        projectRoles: async (owner, projects) => (await contentAccess.service.viewProjects(owner, projects)).projects,
        runtimes: async (owner) => harnessFeature.registry.catalog(await cliPrincipal(owner)),
        mediaConfigured: creationMediaExecutors !== undefined,
        artifactsConfigured: true,
        transfersConfigured: true,
      },
      {
        ...cliAdministrationCommands({
          administrator: authorizeCliAdmin,
          probe: async (owner, id) => harnessFeature.registry.probe(await cliPrincipal(owner), id, defaultCwd),
          storage: () => originalStorage.configuration.read(),
          database: () => databaseManagement.service.overview(true),
          users: localAccountFeature?.accounts,
          invite: localAccountFeature?.invite,
          runtimeEnabled: async (owner, id, revision, enabled) =>
            harnessFeature.registry.setEnabled(await cliPrincipal(owner), id, revision, enabled),
        }),
        ...cliProjectCommands({
          authorize: async (owner, project) => {
            await authorizeCliProject(owner, project);
            await contentAccess.require(owner, project, "contribute");
          },
          administrator: authorizeCliAdmin,
          create: (owner, input, revision, operationId) =>
            projectWorkspaces.create(input, revision, operationId, owner),
          update: async (input, revision) => projectCatalog.save(input, revision),
          project: async (id) => projectCatalog.project(id),
          setMember: async (owner, project, id, role, revision) => {
            const member = (await localAccountFeature?.accounts.projectDirectory())?.find((row) => row.id === id);
            if (!member) throw new CliError("notFound", 404);
            await contentAccess.service.set(owner, { project, owner: member.owner, role, revision });
            return { revision: (await contentAccess.service.grants(owner, project)).revision };
          },
          membership: async (id) => (await projectCatalog.sessionMembership(id))?.projectId,
          sessionProject: async (owner, id) => {
            const principal = await cliPrincipal(owner);
            if (!principal.administrator) throw new CliError("notFound", 404);
            const managedId = harnessId(id);
            if (managedId) {
              const managed = (await harnessFeature.conversations.list(principal)).find((item) => item.id === managedId);
              if (!managed) throw new CliError("notFound", 404);
              return managed.projectId;
            }
            await cliNativeRead(id);
            return null;
          },
          assign: async (owner, project, id, revision) => {
            const principal = await cliPrincipal(owner);
            if (!principal.administrator) throw new CliError("notFound", 404);
            const managedId = harnessId(id);
            if (managedId)
              return harnessFeature.conversations.withAssignmentCheckpoints(principal, [managedId], async (sessions) =>
                projectCatalog.assign(project, sessions, revision),
              );
            const native = await cliNativeRead(id);
            return projectCatalog.assign(
              project,
              [{ ...native, updatedAt: Number(native.updatedAt) || 0 }],
              revision,
            );
          },
          detach: async (owner, project, id, revision) => {
            const principal = await cliPrincipal(owner);
            if (!principal.administrator) throw new CliError("notFound", 404);
            const managedId = harnessId(id);
            const detach = async () => {
              const snapshot = await projectCatalog.forgetSession(id, { projectId: project, revision });
              if (!snapshot) throw new CliError("notFound", 404);
              return snapshot;
            };
            const memory = harnessFeature.projectMemory;
            if (managedId)
              return harnessFeature.conversations.detachProject(principal, managedId, project, (tx) =>
                memory.withSessionDetachment(owner, project, id, detach, tx),
              );

            const native = await cliNativeRead(id);
            if (native.status?.type === "active") throw new CliError("conflict", 409);
            return memory.withSessionDetachment(owner, project, id, detach);
          },
          changed: (snapshot) => broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) }),
        }),
        "projects.members.list": async ({ owner }, { project }, signal) => {
          const projectId = String(project);
          await authorizeCliProject(owner, projectId);
          if (!localAccountFeature || projectId === "personal") throw new CliError("notFound", 404);
          const membership = await contentAccess.service.projectMembership(owner, projectId);
          if (!membership) throw new CliError("forbidden", 403);
          signal.throwIfAborted();
          const roles = new Map(
            membership.grants.filter(({ role }) => role !== "blocked").map(({ owner, role }) => [owner, role]),
          );
          const directory = await localAccountFeature.accounts.projectDirectory();
          const members = directory.flatMap(({ id, username, owner }) => {
            const creator = owner === membership.owner;
            const role = creator ? "contributor" : roles.get(owner);
            return role ? [{ id, username, role, creator }] : [];
          });
          return { revision: membership.revision, members };
        },
        ...cliLibraryCommands({
          administrator: authorizeCliAdmin,
          authorize: cliProjectAccess,
          templates: templateCatalogFeature.catalog,
          skills: skillFeature.catalog,
          assistants: {
            list: async (owner) => botFeature.listAssistants(owner),
            read: async (owner, id) => botFeature.readAssistant(owner, id),
            keys: (owner, id) => botFeature.assistantKeys(owner, id),
            configure: botFeature.configureAssistant,
            issue: botFeature.issueAssistantKey,
            revoke: botFeature.revokeAssistantKey,
          },
          creations: cliCreationService,
          assets: cliAssetReader,
          memory: harnessFeature.projectMemory,
          sessionMemory: {
            read: async (owner, reference, project) => {
              const id = harnessId(reference);
              if (!id) throw new CliError("invalidInput");
              return harnessFeature.conversations.memorySettings(await cliPrincipal(owner), id, project);
            },
            update: async (owner, reference, project, input) => {
              const id = harnessId(reference);
              if (!id) throw new CliError("invalidInput");
              return harnessFeature.conversations.configureMemory(await cliPrincipal(owner), id, input, project);
            },
          },
        }),
        ...cliJobCommands({
          authorize: authorizeCliProject,
          creations: cliCreationService,
          knowledge: knowledgeFeature.service,
        }),
        ...cliSessionCommands({
          authorize: cliProjectAccess,
          principal: cliPrincipal,
          managed: harnessFeature.conversations,
          memberships: async () =>
            new Map((await projectCatalog.snapshot()).assignments.map(({ id, projectId }) => [id, projectId] as const)),
          membership: async (id) => (await projectCatalog.sessionMembership(id))?.projectId,
          nativeList: (cursor) => cliNativeDiscovery.history({ cursor }),
          nativeRead: cliNativeRead,
          nativeHistory: (id, cwd, cursor) => readHarnessSourcePage(threadHub, id, cwd, cursor),
        }),
        "knowledge.rules.list": async ({ owner }, { project }, signal) => {
          const projectId = String(project);
          await authorizeCliProject(owner, projectId);
          signal.throwIfAborted();
          return { rules: [await searchFeature.rulePolicy(owner, projectId)] };
        },
        "knowledge.rules.read": async ({ owner }, { project, id }, signal) => {
          const projectId = String(project);
          await authorizeCliProject(owner, projectId);
          signal.throwIfAborted();
          const rule = await searchFeature.rulePolicy(owner, projectId);
          if (rule.id !== id) throw new CliError("notFound", 404);
          return { rule };
        },
        "knowledge.rules.create": async ({ owner }, { project, payload }, signal) => {
          const projectId = String(project);
          await authorizeCliProject(owner, projectId);
          await contentAccess.require(owner, projectId, "contribute");
          signal.throwIfAborted();
          return { rule: await searchFeature.changeRulePolicy(owner, projectId, undefined, 0, payload, signal) };
        },
        "knowledge.rules.update": async ({ owner }, { project, id, revision, payload }, signal) => {
          const projectId = String(project);
          await authorizeCliProject(owner, projectId);
          await contentAccess.require(owner, projectId, "contribute");
          if (typeof id !== "string" || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
            throw new CliError("invalidInput");
          signal.throwIfAborted();
          return { rule: await searchFeature.changeRulePolicy(owner, projectId, id, revision, payload, signal) };
        },
        "sources.ingest": cliIngestion({
          access: cliProjectAccess,
          documents: async (owner, project) => (await cliDocuments(owner, project)).spaces,
          assets: async (owner, project) => (await cliDocuments(owner, project, true)).creations,
          originals: cliAssetReader,
          sources: new DocumentSourceReader(fileRoots),
        }),
        ...cliWorkspace.application,
        ...cliDocumentCommands({
          authorize: cliProjectAccess,
          documents: cliDocuments,
        }),
        ...cliDeliveryCommands({
          authorize: cliProjectAccess,
          builds: siteBuildFeature.service,
          website: sitePublicationFeature.service,
          social: sitePublicationFeature.social,
          targets: async (owner, project) => {
            const [website, social] = await Promise.all([
              sitePublicationFeature.connections.list(owner, project),
              sitePublicationFeature.accounts.list(owner, project),
            ]);
            return { website, social };
          },
        }),
      },
    ),
  },
  report: () => console.warn("[cli] Client authentication is unavailable"),
});
function provisionLocalCli() {
  if (
    !clusterConfig &&
    config.authMode === "password" &&
    process.env.PANDA_FORCE_LOCAL_CLI_BOOTSTRAP === "true" &&
    authState.administrator
  )
    return cliFeature.provisionLocal(
      publicationOwner(authState, {}),
      "http://" + (host === "::1" ? "[::1]" : "127.0.0.1") + ":" + port,
    );
}
searchChanged = (project, owner) =>
  queueMicrotask(() => {
    void searchFeature
      .changed(project, owner)
      .catch(() => console.warn("[search] A content change will be recovered by reconciliation"));
  });
const accountLoader = createAccountIdentityLoader(async (refresh) => {
  const account = await request("account/read", { refreshToken: refresh });
  return resolveAccountIdentity(account);
});
const handleEngineMessage = createEngineNotifications({
  presentBrowserData,
  projectCatalog,
  pendingEngineRequests,
  autoContinueRecovery,
  reviewDiffs,
  recoverMessageQueue,
  threadHub,
  accountLoader,
  request,
  broadcast,
});
engineDriver.subscribe((event) => {
  if (event.kind === "notification" || event.kind === "approval") {
    if (directoryPolicy.envelope(event.envelope)) {
      if (event.kind === "notification") harnessFeature.nativeMemory.observe(event.envelope);
      handleEngineMessage(event.envelope);
    }
  } else if (event.kind === "connected") {
    const info = event.info;
    broadcast({ type: "bridge/status", status: "connected", info, engine: engineDriver.descriptor });
  } else {
    accountLoader.invalidate();
    reviewDiffs.clear();
    threadHub.clearHistory();
    pendingEngineRequests.clear();
    threadHub.clearSubscriptions();
    broadcast({ type: "bridge/status", status: "disconnected", code: event.code, signal: event.signal });
    if (shuttingDown) maybeFinishShutdown();
  }
});

async function request(method: string, params: Record<string, unknown> = {}) {
  const result = await installedEngine.request(method, params);
  return presentBrowserData(result);
}

function sendRaw(message: object) {
  if (!isRecord(message) || (typeof message.id !== "string" && typeof message.id !== "number"))
    throw new Error("Invalid engine response identity");
  engineDriver.respond(message.id, message.result, message.error);
}

function maybeFinishShutdown() {
  if (
    shuttingDown &&
    httpClosed &&
    backgroundStopped &&
    activeHttpRequests === 0 &&
    engineDriver.fullyStopped() &&
    !finishingShutdown
  ) {
    finishingShutdown = true;
    void (async () => {
      await closeApplicationStorage({
        drainCatalog: drainCatalogUpdates,
        plugins: pluginFeature,
        skills: skillFeature,
        skillWorkspace: skillWorkspaceFeature,
        gadgets: gadgetFeature,
        portable: portableTemplateFeature,
        documents: documentFeature,
        catalog: projectCatalog,
        accounts: localAccountFeature,
        database: applicationDatabase,
        cluster,
      });
      process.exit(shutdownExitCode);
    })().catch((error) => {
      console.warn("[PandaForce] Shutdown could not complete", error instanceof Error ? error.name : "unknown");
      process.exit(1);
    });
  }
}
function trackHttpRequests(handler: Parameters<typeof withRequestErrors>[0]) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    activeHttpRequests++;
    try {
      await handler(req, res);
    } finally {
      activeHttpRequests--;
      maybeFinishShutdown();
    }
  };
}

function broadcast(data: object) {
  const visible = directoryPolicy.event(data);
  if (!visible) return;
  if (cluster) cluster.publish(visible, deliver);
  else deliver(visible);
}
function deliver(data: object, event?: import("./cluster/contracts.js").JournalEvent) {
  for (const client of clients)
    if (client.readyState === WebSocket.OPEN) client.send(browserWire.stringify(client, data));
  for (const client of sseClients)
    if (!client.writableEnded)
      client.write(
        `${event ? "id: " + event.fence + ":" + event.sequence + "\n" : ""}data: ${browserWire.stringify(client, data)}\n\n`,
      );
}

const localBrowserMessage = createBrowserEngine({
  sendRaw,
  attachmentStorage,
  defaultCwd,
  browseRoots,
  presentBrowserData,
  appServerConnection,
  projectVisibility,
  projectCatalog,
  projectWorkspaces,
  directoryPolicy,
  goalStore,
  pendingEngineRequests,
  autoContinueRecovery,
  recoverMessageQueue,
  threadHub,
  request,
  broadcast,
});

function validateBrowserResponse(message: unknown) {
  if (
    !isRecord(message) ||
    !["engine/response", "engine/error", "codex/response", "codex/error"].includes(String(message.type))
  )
    return;
  if (
    (typeof message.requestId === "string" || typeof message.requestId === "number") &&
    pendingEngineRequests.has(message.requestId)
  )
    engineDriver.validateResponse(message.requestId, message.result, message.error);
}
const dispatchBrowserMessage = (message: unknown) =>
  cluster ? cluster.dispatch(message, localBrowserMessage, validateBrowserResponse) : localBrowserMessage(message);

async function handleClient(client: WebSocket, message: unknown) {
  try {
    client.send(JSON.stringify(await dispatchBrowserMessage(message)));
  } catch (error) {
    client.send(JSON.stringify(rpcErrorPayload(isRecord(message) ? message.id : undefined, error)));
  }
}

function sendAuthError(res: ServerResponse, status: number, error: string, extraHeaders: Record<string, string> = {}) {
  respondJson(res, status, { error }, extraHeaders);
}

function encodeContentDispositionFilename(filename: string) {
  return encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const notifications = new NotificationCenter([
  creationNotificationSource("creation", () => creationFeature.service),
  creationNotificationSource(
    "personal-creation",
    async (owner) => (await personalContent.forOwner(owner)).creation?.service,
  ),
]);
const remoteRegistry = new RemoteRegistry(config.stateRoot);
const remoteSessions = new RemoteTerminalSessions(remoteRegistry);
const remoteHostKeys = new RemoteHostKeyProbe();
const dispatchApiRoute = createRouter([
  ...notificationRoutes(notifications, resolveOwner),
  ...remoteConnectionRoutes(remoteRegistry, remoteSessions, remoteHostKeys, resolveOwner),
  ...harnessFeature.routes,
  ...applicationRuntimeRoutes(applicationRuntime, resolveOwner, creationFeature.creationCapabilities),
  ...creationMediaExecutorRoutes(creationMediaExecutors, resolveOwner),
  ...(localAccountFeature?.routes ?? []),
  ...gadgetFeature.routes,
  ...contentAccess.routes,
  ...databaseManagement.routes,
  ...originalStorage.routes,
  ...botFeature.routes,
  ...cliFeature.routes,
  ...searchFeature.routes,
  ...knowledgeFeature.routes,
  ...contentSourceRoutes({ owner: resolveOwner, originals: readOriginalSources }),
  personalCopyRoute({
    personal: personalContent,
    projects: fileDocuments,
    owner: resolveOwner,
  }),
  ...personalContent.routes(),
  ...creationFeature.routes,
  ...templatePreviewFeature.routes,
  ...pluginFeature.routes,
  ...skillFeature.routes,
  ...templateCatalogFeature.routes,
  ...skillWorkspaceFeature.routes(templateCatalogFeature.catalog),
  ...portableTemplateFeature.routes,
  ...nativeThemeFeature.routes,
  ...nativeSlidesFeature.routes,
  ...nativeSampleFeature.routes,
  ...packageSourceFeature.routes,
  ...sourceThemeRoutes(documentFeature.service, resolveOwner),
  ...creativeAssetRoutes({
    owner: resolveOwner,
    canWrite: async (owner, project) => {
      try {
        await contentAccess.require(owner, project, "contribute");
        return true;
      } catch {
        return false;
      }
    },
    read: async (owner, project) => {
      await contentAccess.require(owner, project, "read");
      return project === "personal" ? personalContent.readCreations(owner) : scopedDocuments(owner, "read").creations;
    },
    write: async (owner, project) => {
      await contentAccess.require(owner, project, "contribute");
      return project === "personal"
        ? (await personalContent.forOwner(owner)).documents.creations
        : scopedDocuments(owner, "contribute").creations;
    },
  }),
  ...projectDocumentPreviewRoutes({
    fileRoutes: fileDocuments.routes,
    fileRoutesFor: (context) => {
      const documents = scopedDocuments(
        publicationOwner(authState, context),
        context.req.method === "GET" ? "read" : "contribute",
      );
      return [
        ...documents.routes,
        ...documentTemplateCreationRoutes(
          portableTemplateFeature.documents,
          documents.navigation,
          (current) => "local:" + resolveOwner(current),
        ),
      ];
    },
    authorizeProject: async (context, project) => {
      const owner = publicationOwner(authState, context),
        action = context.req.method === "GET" ? "read" : "contribute";
      if (await documentStorage.files(project)) await contentAccess.require(owner, project, action);
      else await contentAccess.requireLegacy(owner, project, action);
    },
    legacyRoutes: documents.authorizedLegacyRoutes,
    usesFiles: (id) => documentStorage.files(id),
    requireProject: requireDocumentProject,
  }),
  ...publishingFeature.routes,
  ...editorialFeature.routes,
  ...siteBuildFeature.routes,
  ...sitePublicationFeature.routes,
  ...bridgeRoutes({
    projectSessions: harnessFeature.projectSessions,
    projectMembers: localAccountFeature
      ? createProjectMembers(localAccountFeature.accounts, contentAccess, resolveOwner)
      : undefined,
    authorizeProjectBinding: (context, project) => contentAccess.require(resolveOwner(context), project, "contribute"),
    projectOwner: (context) => (authState.administrator ? publicationOwner(authState, context) : undefined),
    browserWire,
    projectless,
    defaultCwd,
    browseRoots,
    request,
    idaasAuth: null,
    attachmentStorage,
    homeDir,
    reviewRoots,
    appServerConnection,
    projectVisibility,
    projectCatalog,
    projectWorkspaces,
    directoryPolicy,
    sseClients,
    pendingEngineRequests,
    threadHub,
    engineDriver,
    broadcast,
    dispatchBrowserMessage,
    cluster,
    watchPasswordSession: (request, close) => passwordAuth.watch(request, close),
  }),
  ...engineImageRoutes(engineImages),
  ...workspaceRoutes({
    projectWorkspaces,
    attachmentStorage,
    imageThumbnail,
    homeDir,
    defaultCwd,
    browseRoots,
    attachmentRoot,
    imageRoots,
    fileRoots,
    threadHub,
    directoryPolicy,
    encodeContentDispositionFilename,
  }),
  ...accountRoutes({ reviewRoots, appServerConnection, reviewDiffs, threadHub, accountLoader, request }),
  ...assetsRoutes({ appRoot, mime }),
]);

const interfaceAssets = createInterfaceAssets(publicDir);
const server = createServer(
  withRequestErrors(
    trackHttpRequests(async (req, res) => {
      let url: URL;
      try {
        url = new URL(req.url || "/", "http://localhost");
      } catch {
        respondJson(res, 400, { error: "Invalid request URL" });

        return;
      }
      if (["/health/startup", "/health/liveness", "/health/readiness"].includes(url.pathname)) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendAuthError(res, 405, "Method not allowed", { allow: "GET, HEAD" });
          return;
        }
        const healthy = url.pathname === "/health/readiness" ? await applicationReady() : ownsApplicationWorkspace();
        respondJson(res, healthy ? 200 : 503, { ok: healthy });
        return;
      }
      if (cluster) {
        try {
          await cluster.verify(req);
        } catch (error) {
          respondJson(res, errorStatus(error), { error: errorMessage(error), code: "cluster_request_rejected" });
          return;
        }
      }
      if (serveOAuthCallback(req, res, url)) return;
      if (await botFeature.handle({ req, res, url })) return;
      if (await cliFeature.handle({ req, res, url })) return;
      const appRoute =
        req.method === "GET" &&
        (Boolean(storageBrowserId(url.pathname)) ||
          ["/", "/invite", "/verify-email", "/reset-password", "/reset-password/new"].includes(url.pathname) ||
          /^\/(?:settings(?:\/[^/]+)?|workspace|bots(?:\/tasks|\/[a-f0-9-]{36}\/(?:chat|tasks|integrations))?|tasks|projects|project|documents|deliverables|connections|create|creation\/[^/]+|skills(?:\/[^/]+)?|publish(?:\/[^/]+)?|new|task\/[^/]+|tools\/[a-z0-9-]+(?:\/terminal\/[a-f0-9-]{36})?)\/?$/.test(
            url.pathname,
          ));
      const loginAssets = new Set([
        ...CREATION_STYLES,
        ...SUPPORTED_LOCALES.map((locale) => `/locales/${locale.code}.json`),
        "/",
        "/index.html",
        "/style.css",
        "/workbench.css",
        "/documents.css",
        "/creative.css",
        "/document-authoring.css",
        "/document-workspace.css",
        "/document-code.css",
        "/document-publication.css",
        "/workbench-forms.css",
        ...KNOWLEDGE_STYLES,
        ...CLI_STYLES,
        ...BOT_STYLES,
        ...DATABASE_STYLES,
        ...ORIGINAL_STORAGE_STYLES,
        ...GADGET_STYLES,
        ...GADGET_RUNTIME_ASSETS,
        "/database-maintenance.bundle.js",
        "/source-import.css",
        "/publishing.css",
        "/builds.css",
        "/delivery.css",
        "/social.css",
        "/session-workspace.css",
        "/message-composer.css",
        "/settings-workspace.css",
        "/workbench-chrome.css",
        "/workbench-layout.css",
        "/appearance.css",
        "/favicon.svg",
        "/auth-bootstrap.js",
        "/i18n.js",
        "/http-client.js",
        "/panda-brand.js",
        "/assets/panda-mark.svg",
        ...INSTALL_ASSETS,
      ]);
      if (await localAccountFeature?.publicHandle(req, res, url)) return;
      if (await passwordAuth.handle(req, res, url)) {
        if (url.pathname === "/api/auth/setup" && req.method === "POST" && res.statusCode === 200)
          await provisionLocalCli();
        return;
      }
      if (!(await passwordAuth.isAuthorized(req))) {
        if (appRoute || loginAssets.has(url.pathname)) {
          const file = resolvePublicAsset(appRoute ? "/" : url.pathname, publicDir);
          if (file) {
            serveStaticAsset(
              req,
              res,
              file,
              mime[extname(file)] || "application/octet-stream",
              interfaceAssets.get(file),
            );
            return;
          }
        }
        unauthorizedResponse(res);
        return;
      }
      if (!sharedWorkspaceAllowed(req) && !memberApiAllowed(url.pathname, req.method ?? "")) {
        respondJson(res, 403, { error: "users.workspaceRestricted" });
        return;
      }
      if (url.pathname === "/api/system/database/maintenance" && req.method === "GET") {
        const activation = await databaseManagement.state.read<{ operationId: string }>("", "activation");
        respondJson(
          res,
          200,
          { operationId: activation?.operationId ?? "", status: "complete" },
          { "cache-control": "no-store" },
        );
        return;
      }
      if (await dispatchApiRoute({ req, res, url })) return;
      const file = resolvePublicAsset(appRoute ? "/" : url.pathname, publicDir);
      if (!file) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      serveStaticAsset(req, res, file, mime[extname(file)] || "application/octet-stream", interfaceAssets.get(file));
    }),
  ),
);

// Bun's default keep-alive timer can close a response while it is still
// draining to a slow client. Disable it for large RPC bodies and SSE streams;
// native RPC deadlines and the reverse proxy still bound request lifetimes.
server.keepAliveTimeout = 0;

const browserConnections = installBrowserConnections({
  browserWire,
  server,
  idaasAuth: null,
  passwordAuth,
  clients,
  sseClients,
  pendingEngineRequests,
  projectVisibility,
  engineDriver,
  browseRoots,
  defaultCwd,
  handleClient,
  openRemoteTerminal: (client, req, url) => remoteSessions.open(client, resolveOwner({ req }), url),
  terminalSocket,
  allowLocalTerminal: !creationMediaExecutors,
  cluster,
});

if (process.env.NODE_ENV === "production") {
  if (!existsSync(resolve(publicDir, "app.bundle.js")))
    throw new Error("Production frontend bundle is missing; build the image first");
} else {
  // The build definition lives only in package.json; development startup reuses it.
  const frontendBuild = Bun.spawnSync(["bun", "run", "build:client"], {
    cwd: appRoot,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (frontendBuild.exitCode !== 0) throw new Error("Frontend build failed; see build:client output");
}

localAccountFeature?.start();
engineDriver.start();
startDelivery();
startApplicationBackground({
  search: searchFeature,
  editorial: editorialFeature,
  creation: creationFeature,
  media: {
    start: () =>
      creationMediaJobs?.start(
        (scope) =>
          scope.projectId === PERSONAL_CONTENT_SCOPE
            ? personalContent.recoverMedia(scope)
            : creationFeature.recoverMedia(scope),
        (error) => reportDiagnostic("creation-media-recovery", error),
      ),
  },
  knowledge: knowledgeFeature,
  previews: templatePreviewFeature,
  goals: goalStore,
});
server.listen(port, host, () => {
  void provisionLocalCli();
  startApplicationIngress({
    sources: packageSourceFeature,
    themes: nativeThemeFeature,
    slides: nativeSlidesFeature,
    samples: nativeSampleFeature,
  });
  console.log(`PandaForce listening on http://${host}:${port}`);
  if (passwordAuth.passwordSetupRequired()) {
    console.warn(
      `[panda-force] Create your administrator account in the browser. No password startup options are required.`,
    );
    console.warn(`[panda-force] Remote installation code: ${passwordAuth.installationCode()}`);
  }
  if (!localhostOnly) {
    const addresses = Object.values(networkInterfaces())
      .flat()
      .filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.family === "IPv4" && !entry.internal);
    for (const entry of addresses) console.log(`LAN: http://${entry.address}:${port} (authentication required)`);
  }
});

botFeature.start();
originalStorage.start();

function shutdown() {
  if (shuttingDown) return;
  goalStore.stop();
  siteBuildFeature.stop();
  pluginFeature.stop();
  shuttingDown = true;
  const harnessDrain = harnessFeature.close().finally(() => projectMemoryText.close());
  // Drain registered-client operations before closing the domain ports they use.
  void drainApplicationBackground({
    cli: cliFeature,
    bots: botFeature,
    search: searchFeature,
    closeCreativeText,
    closeMaterialText,
    originals: originalStorage,
    knowledge: knowledgeFeature,
    creation: creationFeature,
    media: creationMediaJobs,
    personal: personalContent,
    publication: sitePublicationFeature,
    editorial: editorialFeature,
    previews: templatePreviewFeature,
    samples: nativeSampleFeature,
    builds: siteBuildFeature,
    themes: nativeThemeFeature,
    slides: nativeSlidesFeature,
    sources: packageSourceFeature,
  })
    .then(() => harnessDrain)
    .then(() => {
      backgroundStopped = true;
      maybeFinishShutdown();
    })
    .catch((error: unknown) => {
      shutdownExitCode = 1;
      console.error("[PandaForce] Background shutdown failed", error instanceof Error ? error.name : "Error");
    });
  engineDriver.cancelRestart();
  engineDriver.rejectPending(new Error("PandaForce is shutting down"));
  browserConnections.close();
  remoteSessions.close();
  remoteHostKeys.close();
  remoteRegistry.close();
  passwordAuth.close();
  engineDriver.stop();
  server.close(() => {
    httpClosed = true;
    maybeFinishShutdown();
  });
  server.closeAllConnections?.();
  const forceExit = setTimeout(() => {
    engineDriver.stop("SIGKILL");
    process.exit(shutdownExitCode);
  }, 5000);
  forceExit.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
