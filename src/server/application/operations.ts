import { systemGadgetPorts } from "../../gadget/system/server/integration.js";
import { upgradeSystemGadgetLayout } from "../../gadget/system/layout.js";
import { registerSystemGadgets } from "../../gadget/system/server/registry.js";
import { sharedWorkspaceAllowed } from "../auth/users/access.js";
import { createConfiguredBotFeature } from "../bots/configured-feature.js";
import { createBotFeature } from "../bots/feature.js";
import { publicationOwner } from "../connections/integration/identity.js";
import { databaseConfigurationSummary } from "../database/config.js";
import { isApplicationSession } from "../engines/application-tools/sessions.js";
import { createGadgetFeature } from "../gadget/feature.js";
import type { ApplicationConversationRuntime } from "./conversation-runtime.js";
import { createDatabaseManagementFeature, databaseAdministratorAllowlist } from "./database/management/feature.js";
import type { ApplicationNativeEngine, NativeWorkspace } from "./native-engine.js";
import type { ApplicationPlatform } from "./platform.js";
import type { ApplicationConfig } from "./types.js";
import type { ApplicationWorkspace } from "./workspace.js";

interface ApplicationOperationsOptions {
  config: ApplicationConfig;
  platform: ApplicationPlatform;
  workspace: ApplicationWorkspace;
  conversationRuntime: ApplicationConversationRuntime;
  connection: NativeWorkspace["connection"];
  request: ApplicationNativeEngine["request"];
  requestRestart?: () => void;
}

export async function createApplicationOperations({
  config,
  platform,
  workspace,
  conversationRuntime,
  connection,
  request,
  requestRestart,
}: ApplicationOperationsOptions) {
  const {
    stores,
    database,
    initialDatabaseChoice,
    auth: { authState, resolveOwner },
  } = platform;
  const {
    projects: { catalog },
    directoryPolicy,
    documents: { contentAccess },
    extensions,
  } = workspace;
  const {
    content: { chatContext },
    runtime,
  } = conversationRuntime;
  const botOptions = {
    stateRoot: config.stateRoot,
    version: config.version,
    connection,
    owner: resolveOwner,
    chatContext,
    runtimes: runtime,
    admission: conversationRuntime.conversations.admission,
  };
  const botFeature = stores
    ? {
        ...createBotFeature({ ...botOptions, store: stores.bots }),
        storageSummary: databaseConfigurationSummary(database.config),
      }
    : await createConfiguredBotFeature(botOptions);
  const gadgetFeature = await createGadgetFeature({
    stateRoot: config.stateRoot,
    upgradeLayout: upgradeSystemGadgetLayout,
    store: stores?.gadgets,
    owner: resolveOwner,
    modules: process.env.PANDA_FORCE_GADGET_MODULES ? JSON.parse(process.env.PANDA_FORCE_GADGET_MODULES) : [],
    register: (registry) =>
      registerSystemGadgets(
        registry,
        systemGadgetPorts({
          snapshot: () => catalog.snapshot(),
          sessions: async () =>
            directoryPolicy.list("thread/list", await request("thread/list", { limit: 20 }), async () => null),
          visible: (session) => directoryPolicy.remember(session),
          projectAccess: (owner, id) => contentAccess.require(owner, id, "read").then(() => {}),
          skills: async (owner, limit) => {
            const page = await extensions.templateCatalogFeature.catalog.list(
              { domain: "skills", state: "enabled", view: "gallery", limit, order: "purpose" },
              owner,
            );
            return page.templates.map((item) => ({
              id: item.key,
              title: item.label.name || item.key,
              template: item,
              description: "",
              version: item.reference.version,
              ...(item.label.nameId ? { titleId: item.label.nameId } : {}),
            }));
          },
          bots: (owner) => botFeature.gadgetSummary(owner),
        }),
      ),
  });
  const databaseAdministrators = databaseAdministratorAllowlist();
  const databaseManagement = createDatabaseManagementFeature({
    stateRoot: config.stateRoot,
    current: database.config,
    bot: botFeature.storageSummary,
    initialChoiceRequired: initialDatabaseChoice,
    owner: resolveOwner,
    administrator: (context) =>
      sharedWorkspaceAllowed(context.req) &&
      (!!authState.administrator || databaseAdministrators.has(publicationOwner(authState, context))),
    requestRestart,
  });
  directoryPolicy.protectSessions(
    (id, session) => botFeature.isSession(id) || isApplicationSession(id, session),
    botFeature.refreshSessions,
  );

  return { botFeature, gadgetFeature, databaseManagement };
}

export type ApplicationOperations = Awaited<ReturnType<typeof createApplicationOperations>>;
