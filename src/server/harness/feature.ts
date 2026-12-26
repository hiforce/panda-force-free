import type { Admission } from "../security/control/admission.js";
import type { ConversationMemory, ConversationMemoryVisuals } from "../conversation-history/memory.js";
import type { ProjectSessionBinding, ProjectSessionMembership } from "../conversation-history/session-membership.js";
import type { HarnessMaterials } from "./materials.js";
import { harnessSummary } from "../../shared/harness/presentation.js";
import { errorCode } from "../../shared/errors.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import type { HarnessHistory, HarnessMetadata } from "./ports.js";
import type { SessionHistory } from "../conversation-history/ports.js";
import type { ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import type { RouteContext } from "../http/router.js";
import { HarnessRegistry, type HarnessPrincipal, type HarnessProfile } from "./registry.js";
import { HarnessConversations } from "./conversations.js";
import { HarnessDiagnostics } from "./diagnostics.js";
import { harnessRoutes, type HarnessMemoryAction } from "./routes.js";
import { readHarnessSourcePage } from "./source-history.js";
export interface HarnessFeatureOptions {
  defaultCwd: string;
  sharedCodex?: boolean;
  profiles: readonly HarnessProfile[];
  admission?: Admission;
  modelConnections?: ModelConnectionResolver;
  historyCommand(): readonly string[];
  workspaces: {
    resolveDirectory(path: string): Promise<string>;
    create(root: string, prefix: string, hostSocket: boolean): Promise<{ cwd: string; cleanup(): Promise<void> }>;
    instructions(cwd: string, id: string): string | Promise<string>;
  };
  nativeHistory: SessionHistory;
  metadata: HarnessMetadata;
  history: HarnessHistory;
  materials: Pick<HarnessMaterials, "resolve">;
  directoryPolicy: ProjectDirectoryPolicy;
  principal(context: RouteContext): HarnessPrincipal;
  project(owner: string, project: string): Promise<{ path: string }>;
  authorizeProject(owner: string, project: string, access?: "read" | "contribute"): Promise<void>;
  sessionMembership(id: string): Promise<ProjectSessionMembership | null>;
  bindSession(project: string, session: ProjectSessionBinding): Promise<void>;
  memory?: ConversationMemory;
  memoryVisuals?: ConversationMemoryVisuals;
}

export async function createHarnessFeature(options: HarnessFeatureOptions) {
  const { metadata, history, materials, principal } = options;
  const registry = new HarnessRegistry(metadata, options.profiles, options.modelConnections, {
    admission: options.admission,
  });
  await registry.initialize();
  // Native execution IDs remain hidden after a restart as well as while the process that created them is alive.
  const { rememberApplicationSession } = await import("../engines/application-tools/sessions.js");
  for (const row of await metadata.list("conversation")) {
    const value: unknown = JSON.parse(row.data);
    if (isRecord(value) && Array.isArray(value.bindings))
      for (const binding of value.bindings)
        if (isRecord(binding) && typeof binding.nativeSessionId === "string")
          rememberApplicationSession(binding.nativeSessionId);
  }
  const conversations = new HarnessConversations({
    sharedCodex: options.sharedCodex,
    metadata,
    history,
    memory: options.memory,
    memoryVisuals: options.memoryVisuals,
    bindProject: options.bindSession,
    registry,
    sourcePage: async (principal, id, cursor) => {
      if (!principal.administrator) throw new HarnessError("forbidden", 403);
      const native = await options.nativeHistory.getThreadMetadata(id);
      const cwd = native.cwd || options.defaultCwd;
      if (!(await options.directoryPolicy.admit(native)) || !options.directoryPolicy.allowsPath(cwd))
        throw new HarnessError("forbidden", 403);
      return readHarnessSourcePage(options.nativeHistory, id, cwd, cursor);
    },
    historyCommand: options.historyCommand(),
    workspace: async (principal, input) => {
      if (!principal.administrator) throw new HarnessError("forbidden", 403);
      let path = input.cwd || options.defaultCwd;
      if (input.projectId) {
        if (input.preserveSourceDirectory)
          await options.authorizeProject(principal.owner, input.projectId, "contribute");
        else path = (await options.project(principal.owner, input.projectId)).path;
      }
      if (!options.directoryPolicy.allowsPath(path)) throw new HarnessError("workspaceUnavailable", 409);
      return options.workspaces.resolveDirectory(path);
    },
    authorize: async (principal, conversation, listProjects) => {
      if (!principal.administrator || !options.directoryPolicy.allowsPath(conversation.cwd))
        throw new HarnessError("forbidden", 403);
      if (conversation.projectId) {
        const id = conversation.projectId;
        const access = listProjects?.get(id) ?? options.authorizeProject(principal.owner, id);
        listProjects?.set(id, access);
        await access;
      }
    },
    attachments: (principal, ids, conversation) => materials.resolve(principal, ids, conversation),
    instructions: (conversation) => options.workspaces.instructions(conversation.cwd, conversation.id),
  });
  const workspace = (prefix: string, shared: boolean) => {
    if (!options.directoryPolicy.allowsPath(options.defaultCwd)) throw new HarnessError("forbidden", 403);
    return options.workspaces.create(options.defaultCwd, prefix, shared);
  };
  const diagnostics = new HarnessDiagnostics(registry, (runtime) =>
    workspace(".panda-harness-ping-", registry.usesHostSocket(runtime.profileId)),
  );
  const routes = (memoryAction?: HarnessMemoryAction) =>
    harnessRoutes({
      memoryAction,
      registry,
      conversations,
      diagnostics,
      principal,
      defaultCwd: options.defaultCwd,
      importSession: async (principal, id) => {
        if (!/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw new HarnessError("invalidInput");
        const native = await options.nativeHistory.getThreadMetadata(id);
        if (!(await options.directoryPolicy.admit(native))) throw new HarnessError("notFound", 404);
        const live = await options.nativeHistory.readLiveThread(id);
        if (isRecord(live) && live.active === true) throw new HarnessError("busy", 409);
        const cwd = native.cwd || options.defaultCwd;
        if (!options.directoryPolicy.allowsPath(cwd)) throw new HarnessError("forbidden", 403);
        const [source, membership] = await Promise.all([
          readHarnessSourcePage(options.nativeHistory, id, cwd),
          options.sessionMembership(id),
        ]);
        return { ...source, projectId: membership?.projectId };
      },
    });
  return {
    registry,
    conversations,
    hostCatalogWorkspace: () => workspace(".panda-harness-catalog-", true),
    projectSessions: {
      get: (context: RouteContext, id: string) => conversations.summary(principal(context), id),
      withAssignmentCheckpoints: <T>(
        context: RouteContext,
        ids: readonly string[],
        commit: (sessions: readonly ProjectSessionBinding[]) => Promise<T>,
      ) => conversations.withAssignmentCheckpoints(principal(context), ids, commit),
      list: async (context: RouteContext) => {
        let identity: HarnessPrincipal;
        try {
          identity = principal(context);
        } catch (error) {
          // Legacy service-only installations have native projects but no personal conversation owner yet.
          if (errorCode(error) === "identityRequired") return [];
          throw error;
        }
        return (await conversations.list(identity)).map(harnessSummary);
      },
    },
    routes,
    async close() {
      await diagnostics.close();
      await conversations.close();
    },
  };
}
