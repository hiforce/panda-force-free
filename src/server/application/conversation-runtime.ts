import { join } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { sharedWorkspaceAllowed } from "../auth/users/access.js";
import { publicationOwner } from "../connections/integration/identity.js";
import { createCodexApplicationEngine } from "../engines/application-tools/codex.js";
import type { ApplicationRuntimePort } from "../engines/application-tools/runtime-port.js";
import { applicationRuntimes } from "../harness/application.js";
import { fileMemoryMaterials } from "../project-memory/integration/file-materials.js";
import { fileMemoryCopies } from "../project-memory/integration/native-copy-destination.js";
import { memoryPackageObjectStorage } from "../project-memory/integration/remote-packages.js";
import { harnessMemoryModels } from "../project-memory/integration/model-runtime.js";
import { LocalTextIndex } from "../search/providers/local.js";
import { createApplicationContent } from "./content.js";
import { createApplicationConversationFeatures } from "./conversations.js";
import { createApplicationMedia } from "./media-runtime.js";
import type { ApplicationNativeEngine, NativeWorkspace } from "./native-engine.js";
import type { ApplicationPlatform } from "./platform.js";
import type { ApplicationConfig } from "./types.js";
import type { ApplicationWorkspace } from "./workspace.js";

interface ConversationRuntimeOptions {
  config: ApplicationConfig;
  platform: ApplicationPlatform;
  workspace: ApplicationWorkspace;
  engine: ApplicationNativeEngine;
  native: NativeWorkspace;
  mediaConfig: Parameters<typeof createApplicationMedia>[1];
  changed(project: string, owner?: string): void;
  broadcast(message: object): void;
}

export async function createApplicationConversationRuntime({
  config,
  platform,
  workspace,
  engine,
  native,
  mediaConfig,
  changed,
  broadcast,
}: ConversationRuntimeOptions) {
  const {
    auth: { authState, runtimeAuthority, resolveOwner },
    stores,
    attachmentStorage,
  } = platform;
  const { projects, documents, directoryPolicy, extensions, originalStorage, passwordConfigured, hostOwner } =
    workspace;
  const { connection, scratchRoot } = native;
  const { contentAccess, projectWorkspaces, scopedDocuments, requireFileDocumentProject } = documents;
  const { catalog } = projects;
  const projectMemoryText = new LocalTextIndex(
    join(config.stateRoot, "harness", "memory-index"),
    join(config.appRoot, "src", "server", "search", "worker-entry.ts"),
  );
  const externalSearch = process.env.PANDA_FORCE_PROJECT_MEMORY_SEARCH_CONNECTION?.trim();
  // These callbacks are consumed by request handlers after the content services are assembled.
  const conversations = await createApplicationConversationFeatures({
    stateRoot: config.stateRoot,
    sharedCodex: connection.mode === "shared",
    defaultCwd: config.defaultCwd,
    browseRoots: config.browseRoots,
    driver: engine.driver,
    nativeHistory: engine.history,
    metadata: stores?.harness,
    materials: () => content.conversationMaterials,
    remoteMaterial: attachmentStorage ? (url) => attachmentStorage.readOriginalUrl(url) : undefined,
    directoryPolicy,
    principal: runtimeAuthority.forRequest,
    project: async (owner, project) => {
      await contentAccess.require(owner, project, "contribute");
      return projectWorkspaces.ensure(project);
    },
    async gitProjectRoot(owner, project, prepare) {
      await contentAccess.require(owner, project, "contribute");
      await catalog.project(project);
      if (prepare) return (await projectWorkspaces.ensure(project)).path;
      return projectWorkspaces.verifiedReady(project).catch(() => undefined);
    },
    async gitProjectPath(project) {
      await catalog.project(project);
      return projectWorkspaces.verifiedReady(project);
    },
    authorizeProject: async (owner, project, access = "read") => {
      if (project !== "personal") await catalog.project(project);
      await contentAccess.require(owner, project, access);
    },
    memoryMaterials: fileMemoryMaterials(join(config.stateRoot, "data", "memory-package-materials"), (owner) =>
      scopedDocuments(owner, "read"),
    ),
    memoryCopyDestination: fileMemoryCopies(async (owner, project, kind) => {
      if (kind === "document") await requireFileDocumentProject(project);
      return scopedDocuments(owner, "contribute");
    }),
    memoryPackageStorage: memoryPackageObjectStorage(originalStorage.configuration, passwordConfigured),
    memorySearch: {
      local: projectMemoryText,
      external: externalSearch,
      resolveExternal: (id: string) => content.searchFeature.projectMemoryText(id, projectMemoryText),
    },
    memoryModels: harnessMemoryModels((): ApplicationRuntimePort => runtime, {
      connection,
      scratchRoot: join(scratchRoot, "memory"),
      version: config.version,
      engineId: engine.driver.descriptor.id,
    }),
    sessionMembership: async (id) => catalog.sessionMembership(id),
    bindSession: async (project, session) => {
      const snapshot = await catalog.bindSession(project, session);
      broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) });
    },
  });
  const { harness } = conversations;
  const runtime: ApplicationRuntimePort = applicationRuntimes({
    registry: harness.registry,
    scratchRoot: join(scratchRoot, "catalog"),
    hostWorkspace: harness.hostCatalogWorkspace,
    async principal(owner) {
      const principal = await runtimeAuthority.forStoredOwner(owner);
      if (!principal) throw new HarnessError("forbidden", 403);
      return principal;
    },
    codex: (selection, directory, purpose) =>
      createCodexApplicationEngine({
        connection,
        scratchDirectory: directory,
        version: config.version,
        purpose,
        model: selection.model || undefined,
        effort: selection.effort ?? "",
        timeoutMs: purpose === "creation" ? 600000 : 180000,
      }),
  });
  const media = createApplicationMedia(config.stateRoot, mediaConfig, conversations.admission);
  const content = await createApplicationContent(
    config,
    stores,
    documents,
    projects,
    extensions,
    resolveOwner,
    connection,
    engine.listModels,
    (context, allowlist) =>
      sharedWorkspaceAllowed(context.req) &&
      (!!authState.administrator || allowlist.includes(publicationOwner(authState, context))),
    changed,
    hostOwner,
    runtime,
    media.executors,
    media.jobs,
  );
  conversations.start();

  return {
    conversations,
    content,
    runtime,
    media,
    close: () => conversations.close().finally(() => projectMemoryText.close()),
  };
}

export type ApplicationConversationRuntime = Awaited<ReturnType<typeof createApplicationConversationRuntime>>;
