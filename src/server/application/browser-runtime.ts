import { LoginProtection } from "../auth/protection/service.js";
import { regionLookup } from "../auth/protection/alerts.js";
import { SecurityIngress } from "../auth/security-ingress.js";
import { securityEndpoint } from "./security-http.js";
import { securityInventory } from "./security-inventory.js";
import { installBrowserConnections } from "../bridge/browser-connections.js";
import { publicationOwner } from "../connections/integration/identity.js";
import { creationNotificationSource } from "../creation/integration/notification-source.js";
import { NotificationCenter } from "../notifications/center.js";
import { createProjectMembers } from "../projects/project-members.js";
import { RemoteHostKeyProbe } from "../remote-terminal/host-key.js";
import { RemoteRegistry } from "../remote-terminal/registry.js";
import { RemoteTerminalSessions } from "../remote-terminal/sessions.js";
import { createApplicationApiDispatch } from "./api-routes.js";
import type { createApplicationCli } from "./cli.js";
import type { ApplicationConversationRuntime } from "./conversation-runtime.js";
import { applicationMime, createApplicationHttpServer } from "./http-server.js";
import type { ApplicationNativeEngine, NativeWorkspace } from "./native-engine.js";
import type { ApplicationOperations } from "./operations.js";
import type { ApplicationCluster, ApplicationPlatform } from "./platform.js";
import type { createApplicationPublication } from "./publication.js";
import { createRealtimeDispatch, subscribeApplicationEngine, type createRealtimeDelivery } from "./realtime.js";
import type { ApplicationConfig } from "./types.js";
import type { ApplicationWorkspace } from "./workspace.js";

interface BrowserRuntimeOptions {
  config: ApplicationConfig;
  platform: ApplicationPlatform;
  workspace: ApplicationWorkspace;
  engine: ApplicationNativeEngine;
  connection: NativeWorkspace["connection"];
  realtime: ReturnType<typeof createRealtimeDelivery>;
  conversationRuntime: ApplicationConversationRuntime;
  operations: ApplicationOperations;
  publication: Awaited<ReturnType<typeof createApplicationPublication>>;
  cli: ReturnType<typeof createApplicationCli>;
  cluster: ApplicationCluster;
  lifecycle: Pick<
    Parameters<typeof createApplicationHttpServer>[0],
    "ownsApplicationWorkspace" | "applicationReady" | "requestSettled"
  >;
}

export function createApplicationBrowserRuntime({
  config,
  platform,
  workspace,
  engine,
  connection: appServerConnection,
  realtime,
  conversationRuntime,
  operations,
  publication,
  cli,
  cluster,
  lifecycle,
}: BrowserRuntimeOptions) {
  const {
    auth: { authState, localAccountFeature, resolveOwner, passwordAuth, runtimeAuthority },
    attachmentStorage,
    imageThumbnail,
  } = platform;
  const {
    projects,
    visibility: projectVisibility,
    directoryPolicy,
    extensions,
    originalStorage,
    documents,
  } = workspace;
  const { browserWire, clients, sseClients, pendingEngineRequests, broadcast } = realtime;
  const {
    conversations: { harness, memory, connectors },
    content,
    runtime,
    media,
  } = conversationRuntime;
  const { botFeature, gadgetFeature, databaseManagement } = operations;
  const { cliFeature, provisionLocalCli } = cli;
  const {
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
  const { projectWorkspaces, contentAccess } = documents;
  const { catalog: projectCatalog, storage: documentStorage } = projects;
  const {
    driver: engineDriver,
    history: threadHub,
    goals: goalStore,
    recovery: autoContinueRecovery,
    recoverQueue: recoverMessageQueue,
    engineImages,
    presentBrowserData,
    reviewDiffs,
    request,
    sendRaw,
  } = engine;
  const accountLoader = subscribeApplicationEngine({
    presentBrowserData,
    projectCatalog,
    pendingEngineRequests,
    autoContinueRecovery,
    reviewDiffs,
    recoverMessageQueue,
    threadHub,
    request,
    broadcast,
    directoryPolicy,
    engineDriver,
    onNativeNotification: (envelope) => memory.native.observe(envelope),
    onDisconnected: lifecycle.requestSettled,
  });
  const { dispatchBrowserMessage, handleClient } = createRealtimeDispatch({
    cluster,
    engineDriver,
    browser: {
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
    },
  });
  const notifications = new NotificationCenter([
    creationNotificationSource("creation", () => content.creationFeature.service),
    creationNotificationSource(
      "personal-creation",
      async (owner) => (await content.personalContent.forOwner(owner)).creation?.service,
    ),
  ]);
  const remoteRegistry = new RemoteRegistry(config.stateRoot);
  const remoteSessions = new RemoteTerminalSessions(remoteRegistry);
  const remoteHostKeys = new RemoteHostKeyProbe();
  const { security, admission } = conversationRuntime.conversations;
  const stopSpending = admission.ledger?.start(localAccountFeature?.mail.spendingNotice.bind(localAccountFeature.mail));
  const ingress = protectBrowser(platform.auth, conversationRuntime);
  const controls = securityEndpoint(security, admission, ingress, (owner) =>
    securityInventory(
      {
        publication,
        projects,
        conversationRuntime,
        botFeature,
        cli: cliFeature,
        accounts: localAccountFeature,
        storage: originalStorage,
        remote: remoteRegistry,
      },
      owner,
    ),
  );
  const dispatchApiRoute = createApplicationApiDispatch({
    owner: resolveOwner,
    documentOwner: (context) => publicationOwner(authState, context),
    notifications,
    remote: {
      registry: remoteRegistry,
      sessions: remoteSessions,
      hostKeys: remoteHostKeys,
      projectAccess: async (owner, project) => {
        await contentAccess.require(owner, project, "contribute");
        return (await projectCatalog.project(project)).name;
      },
    },
    conversations: { harness, memory, connectors, images: engineImages },
    engines: { runtime, runtimeOwner: (context) => runtimeAuthority.forRequest(context).owner, media: media.executors },
    management: {
      accounts: localAccountFeature,
      gadgets: gadgetFeature,
      database: databaseManagement,
      originals: originalStorage,
      bots: botFeature,
      cli: cliFeature,
    },
    content,
    extensions,
    publication,
    documents,
    documentStorage,
    bridge: {
      projects: {
        catalog: projectCatalog,
        workspaces: projectWorkspaces,
        projectSessions: harness.projectSessions,
        projectMembers: localAccountFeature
          ? createProjectMembers(localAccountFeature.accounts, contentAccess, resolveOwner)
          : undefined,
        authorizeProjectBinding: (context, project) =>
          contentAccess.require(resolveOwner(context), project, "contribute"),
        projectOwner: (context) => (authState.administrator ? publicationOwner(authState, context) : undefined),
        directoryPolicy,
        request,
        getSession: (id) => threadHub.getThreadMetadata(id),
        observeNativeThreadState: threadHub.observeNativeThreadState,
        broadcast,
      },
      events: {
        browserWire,
        cluster,
        watchPasswordSession: (request, close) => passwordAuth.watch(request, close),
        idaasAuth: null,
        projectVisibility,
        directoryPolicy,
        sseClients,
        engineDriver,
        pendingEngineRequests,
      },
      visibility: { directoryPolicy, projectVisibility, broadcast },
      environment: {
        initialChoice: async () =>
          (await databaseManagement.state.read<{ initialChoiceRequired: boolean }>("", "installation"))
            ?.initialChoiceRequired ?? true,
        appServerConnection,
        attachmentStorage,
        browseRoots,
        defaultCwd,
        engineDriver,
        homeDir,
        projectless,
        reviewRoots,
      },
      dispatchBrowserMessage,
    },
    workspace: {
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
    },
    review: { reviewRoots, appServerConnection, reviewDiffs, threadHub, accountLoader, request },
    assets: { appRoot, mime: applicationMime },
  });
  const http = createApplicationHttpServer({
    publicDir,
    ...lifecycle,
    cluster,
    botWebhook: (context) => botFeature.handle(context),
    cliRequest: (context) => cliFeature.handle(context),
    publicAccount: localAccountFeature ? (req, res, url) => localAccountFeature.publicHandle(req, res, url) : undefined,
    passwordAuth,
    provisionLocalCli,
    maintenanceOperation: async () =>
      (await databaseManagement.state.read<{ operationId: string }>("", "activation"))?.operationId,
    ingress,
    dispatchApiRoute: async (context) => (await controls(context)) || dispatchApiRoute(context),
  });
  const connections = installBrowserConnections({
    browserWire,
    server: http.server,
    idaasAuth: null,
    passwordAuth: { ...passwordAuth, ingress },
    clients,
    sseClients,
    pendingEngineRequests,
    projectVisibility,
    engineDriver,
    browseRoots,
    defaultCwd,
    handleClient,
    openRemoteTerminal: (client, req, url) => remoteSessions.open(client, resolveOwner({ req }), url),
    terminalSocket: media.terminalSocket,
    allowLocalTerminal: !media.executors,
    cluster,
  });
  return {
    ...http,
    close() {
      stopSpending?.();
      connections.close();
      remoteSessions.close();
      remoteHostKeys.close();
      remoteRegistry.close();
      passwordAuth.close();
    },
  };
}

export type ApplicationBrowserRuntime = ReturnType<typeof createApplicationBrowserRuntime>;

function protectBrowser(
  { localAccountFeature, passwordAuth }: ApplicationPlatform["auth"],
  conversationRuntime: ApplicationConversationRuntime,
) {
  const { security } = conversationRuntime.conversations;
  const ingress = new SecurityIngress(
    security,
    (process.env.PANDA_FORCE_TRUSTED_PROXIES ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
  if (localAccountFeature)
    passwordAuth.protect?.(
      new LoginProtection({
        store: conversationRuntime.conversations.metadata,
        address: ingress.address,
        region: regionLookup(process.env.PANDA_FORCE_LOGIN_REGIONS),
        initialize: () => localAccountFeature.mail.initialize(),
        cipher: localAccountFeature.mail.cipher,
        alert: localAccountFeature.alert,
      }),
    );
  return ingress;
}
