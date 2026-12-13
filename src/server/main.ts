import { createApplicationBrowserRuntime } from "./application/browser-runtime.js";
import { createApplicationCli } from "./application/cli.js";
import { createApplicationConversationRuntime } from "./application/conversation-runtime.js";
import { readMediaWorkerConfig } from "./application/media-runtime.js";
import {
  createApplicationEngineImages,
  createApplicationNativeEngine,
  resolveNativeWorkspace,
} from "./application/native-engine.js";
import { createApplicationOperations } from "./application/operations.js";
import { claimApplicationWorkspace, createApplicationPlatform } from "./application/platform.js";
import { createApplicationPublication } from "./application/publication.js";
import { createRealtimeDelivery } from "./application/realtime.js";
import { runApplication } from "./application/run.js";
import { createApplicationShutdown } from "./application/shutdown.js";
import { createApplicationWorkspace } from "./application/workspace.js";
import { assertStartupAuth, config } from "./config.js";
import { installedHarnessTypes } from "./plugins/harness-types.js";
import { installedStorageTypes } from "./plugins/storage-types.js";
import type { ApplicationRuntimePort } from "./engines/application-tools/runtime-port.js";

/**
 * Composition root for one application lifetime. Shared native daemons outlive browser clients
 * and workers. Persistent metadata, model state and workspaces have distinct storage owners.
 */
installedHarnessTypes();
installedStorageTypes();
const mediaConfig = readMediaWorkerConfig();
const native = await resolveNativeWorkspace(config);
const platform = await createApplicationPlatform(config, assertStartupAuth);
const images = createApplicationEngineImages(config, platform, (method, params): Promise<unknown> =>
  engine.request(method, params),
);
const { cluster, clustered } = await claimApplicationWorkspace(native.connection.mode);
console.info(
  "[PandaForce] Native engine connection",
  JSON.stringify({ mode: native.connection.mode, cwd: config.defaultCwd }),
);
let invalidateSearch: (project: string, owner?: string) => void = () => {};
const changed = (project: string, owner?: string) => invalidateSearch(project, owner);
const workspace = await createApplicationWorkspace(config, platform, native.connection.mode === "shared", changed);
const { projects, extensions, documents, directoryPolicy, originalStorage } = workspace;
const publication = await createApplicationPublication(
  config,
  projects,
  documents,
  extensions,
  platform.auth.resolveOwner,
  (): ApplicationRuntimePort => conversationRuntime.runtime,
);
const realtime = createRealtimeDelivery({ cluster, directoryPolicy });
const shutdown = createApplicationShutdown();
const engine = createApplicationNativeEngine(
  config,
  {
    connection: native.connection,
    isShuttingDown: shutdown.stopping,
    authorize: () => cluster?.assertOwner(),
    admit: (params, send) =>
      conversationRuntime.conversations.admission.run(
        {
          owner: workspace.hostOwner() ?? "installation",
          runtimeId: config.engineId,
          source: "runtime:" + config.engineId,
          model: typeof params.model === "string" ? params.model : undefined,
        },
        undefined,
        send,
        { channel: "native" },
      ),
    broadcast: realtime.broadcast,
  },
  images,
);
const conversationRuntime = await createApplicationConversationRuntime({
  config,
  platform,
  workspace,
  engine,
  native,
  mediaConfig,
  changed,
  broadcast: realtime.broadcast,
});
const operations = await createApplicationOperations({
  config,
  platform,
  workspace,
  conversationRuntime,
  connection: native.connection,
  request: engine.request,
  requestRestart: process.env.PANDA_FORCE_MANAGED_RESTART === "1" && !clustered ? shutdown.restart : undefined,
});

function ownsApplicationWorkspace() {
  if (shutdown.stopping()) return false;
  try {
    cluster?.assertOwner();
    return true;
  } catch {
    return false;
  }
}
async function applicationReady() {
  return ownsApplicationWorkspace() && engine.driver.connected && (await platform.databaseReady());
}

const { conversations, content, media } = conversationRuntime;
const cli = createApplicationCli({
  config,
  database: platform.stores?.cli,
  authentication: platform.auth,
  projectCatalog: projects.catalog,
  documents,
  conversations,
  content,
  extensions,
  publication,
  botFeature: operations.botFeature,
  databaseManagement: operations.databaseManagement,
  originalStorage,
  creationMediaExecutors: media.executors,
  native: { directoryPolicy, threadHub: engine.history, request: engine.request, broadcast: realtime.broadcast },
  applicationReady,
  clustered,
  localBootstrap: process.env.PANDA_FORCE_LOCAL_CLI_BOOTSTRAP === "true",
});
invalidateSearch = (project, owner) =>
  queueMicrotask(() => {
    void content.searchFeature
      .changed(project, owner)
      .catch(() => console.warn("[search] A content change will be recovered by reconciliation"));
  });

const browser = createApplicationBrowserRuntime({
  config,
  platform,
  workspace,
  engine,
  connection: native.connection,
  realtime,
  conversationRuntime,
  operations,
  publication,
  cli,
  cluster,
  lifecycle: { ownsApplicationWorkspace, applicationReady, requestSettled: shutdown.check },
});
runApplication({
  config,
  platform,
  workspace,
  engine,
  conversationRuntime,
  operations,
  publication,
  cli,
  browser,
  cluster,
  shutdown,
});
