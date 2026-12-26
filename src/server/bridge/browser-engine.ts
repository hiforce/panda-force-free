import { needsAttachmentWorkspace, stripAttachmentWorkspaceContext } from "../../shared/attachment-workspace.js";
import { BROWSER_STEERING_RECEIPT } from "../../shared/browser-rpc-compat.js";
import { attachmentsFromInput, composerTextFromInput } from "../../shared/engine/composer-input.js";
import type { NativeInput } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";
import { isAllowedBrowserRpcMethod } from "../auth/security.js";
import { ProjectError } from "../projects/catalog-values.js";
import { publishCatalogUpdate } from "../projects/publish.js";
import { browserEnvelope } from "../protocol/browser.js";
import { threadFromResult } from "../protocol/native.js";
import { attachmentInstructions } from "../workspace/attachment-workspace.js";
import type { EngineEnvelope } from "../../shared/engine/contracts.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import type { EngineConnection, ObjectAttachmentStorage, ProjectVisibilityRepository } from "../contracts/runtime.js";
import type { SessionHistory } from "../conversation-history/ports.js";
import type { ProjectRepository } from "../projects/catalog-port.js";
import { projectSessionRequest, type ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import type { ProjectWorkspaceService } from "../projects/workspaces/service.js";
import type { createAutoContinueRecovery } from "./auto-continue.js";
import { createBrowserDispatch, type DispatchContext } from "./browser-dispatch.js";
import {
  installSharedSessionResolvers,
  observeBrowserSessions,
  presentSessionResult,
} from "./shared-session-routes.js";
import { installSteeringReceipts } from "./steering-receipts.js";

async function prepareAttachmentContext(
  { method, params }: DispatchContext,
  browseRoots: string[],
  defaultCwd: string,
  readSession: SessionHistory["getThreadMetadata"],
) {
  if (!["turn/start", "turn/steer", "thread/queue/add"].includes(method) || !params.input?.length) return;
  if (!params.threadId) throw new Error("Invalid attachment session id");
  const threadId = params.threadId;
  const input = params.input.flatMap<NativeInput>((part) => {
    if (part.type !== "text") return [part];
    const text = stripAttachmentWorkspaceContext(part.text);
    return text === part.text ? [part] : text ? [{ ...part, text }] : [];
  });
  params.input = input;
  if (
    !needsAttachmentWorkspace({
      text: composerTextFromInput(input),
      hasAttachments: attachmentsFromInput(input).length > 0,
    })
  )
    return;
  const context = await attachmentInstructions(
    async () => (method === "turn/start" && params.cwd) || (await readSession(threadId)).cwd || defaultCwd,
    browseRoots,
    threadId,
  );
  params.input = [...input, { type: "text", text: context }];
}

interface BrowserEnginePorts {
  sendRaw(message: object): void;
  attachmentStorage: Pick<ObjectAttachmentStorage, "prepareInput"> | null;
  defaultCwd: string;
  browseRoots: string[];
  presentBrowserData<T>(value: T): T;
  appServerConnection: EngineConnection;
  projectVisibility: ProjectVisibilityRepository;
  projectCatalog: Pick<ProjectRepository, "bindSession" | "forgetSession" | "refreshSessions">;
  projectWorkspaces: Pick<ProjectWorkspaceService, "ensure">;
  directoryPolicy: Pick<
    ProjectDirectoryPolicy,
    "list" | "allowExternal" | "assertRequest" | "remember" | "browserSnapshot" | "visibility"
  >;
  goalStore: { refresh(): void; emit(id: unknown): void };
  pendingEngineRequests: Map<number | string, EngineEnvelope>;
  autoContinueRecovery: Pick<ReturnType<typeof createAutoContinueRecovery>, "onExplicitInput" | "onSubmitted">;
  recoverMessageQueue(id: unknown): Promise<unknown>;
  threadHub: Pick<
    SessionHistory,
    | "getThreadMetadata"
    | "readConversationHistory"
    | "readBrowserThread"
    | "readBrowserTurns"
    | "readLiveThread"
    | "subscribeSharedThread"
    | "observeNativeThreadState"
    | "invalidateHistory"
    | "markSubscribed"
  >;
  request: RpcRequest;
  broadcast(message: object): void;
}

function installBrowserDirectoryGate(
  dispatch: Pick<ReturnType<typeof createBrowserDispatch>, "before">,
  directoryPolicy: BrowserEnginePorts["directoryPolicy"],
  getSession: SessionHistory["getThreadMetadata"],
) {
  dispatch.before(({ method, params, flags }) =>
    directoryPolicy.allowExternal && method !== BROWSER_STEERING_RECEIPT && typeof params.threadId !== "string"
      ? undefined
      : directoryPolicy.assertRequest(method, params, flags, (id) => getSession(id)),
  );
}

function installProjectCatalogUpdates(
  browserDispatch: Pick<ReturnType<typeof createBrowserDispatch>, "after">,
  {
    projectCatalog,
    directoryPolicy,
    broadcast,
  }: Pick<BrowserEnginePorts, "projectCatalog" | "directoryPolicy" | "broadcast">,
  isCurrent: (context: DispatchContext) => boolean,
) {
  browserDispatch.after(async ({ method, flags, result }) => {
    if (method !== "thread/start" || typeof flags.pandaProjectId !== "string") return;
    const thread = threadFromResult(result);
    if (!thread) return;
    // A native creation is already committed. Metadata failure must never look like a retryable creation failure.
    await publishCatalogUpdate(broadcast, async () => {
      const snapshot = await projectCatalog.bindSession(flags.pandaProjectId as string, {
        ...thread,
        updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : undefined,
      });
      if (isRecord(result)) {
        result.pandaProjectId = flags.pandaProjectId;
        result.pandaProjectCatalog = await directoryPolicy.browserSnapshot(snapshot);
      }
      return snapshot;
    });
  });
  browserDispatch.after(async (context) => {
    const { method, params, result } = context;
    if (method === "thread/list" && !isCurrent(context)) return;
    await publishCatalogUpdate(broadcast, async () => {
      const snapshot = await (method === "thread/delete" && typeof params.threadId === "string"
        ? projectCatalog.forgetSession(params.threadId)
        : method === "thread/name/set" && typeof params.threadId === "string"
          ? projectCatalog.refreshSessions([{ id: params.threadId, name: params.name }])
          : isRecord(result) && Array.isArray(result.data) && method === "thread/list"
            ? projectCatalog.refreshSessions(result.data)
            : null);
      return snapshot;
    });
  });
}

/** Composes browser RPC handlers without owning the native connection or its storage. */
export function createBrowserEngine({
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
  request: nativeRequest,
  broadcast,
}: BrowserEnginePorts) {
  const request = projectSessionRequest(
    nativeRequest,
    directoryPolicy,
    threadHub.getThreadMetadata,
    threadHub.observeNativeThreadState,
  );
  const browserDispatch = createBrowserDispatch({
    isAllowedMethod: isAllowedBrowserRpcMethod,
    request,
    pendingServerRequests: pendingEngineRequests,
    sendRaw,
    broadcast,
  });
  const sessionObservation = observeBrowserSessions(browserDispatch, threadHub.observeNativeThreadState, (thread) =>
    directoryPolicy.remember(thread),
  );
  installBrowserDirectoryGate(browserDispatch, directoryPolicy, threadHub.getThreadMetadata);
  installSteeringReceipts(browserDispatch);
  const recoveryClaims = new WeakMap<object, number>();
  browserDispatch.resolve("thread/start", async ({ params, flags }) => {
    if (flags.pandaProjectId === undefined) return undefined;
    if (typeof flags.pandaProjectId !== "string" || !flags.pandaProjectId)
      throw new ProjectError(400, "projects.errorInvalidProjectDetails");
    const workspace = await projectWorkspaces.ensure(flags.pandaProjectId);
    params.cwd = workspace.path;
    return request("thread/start", params);
  });
  browserDispatch.before(({ method, params }) => {
    if (method === "thread/list" && appServerConnection.mode === "shared") params.useStateDbOnly = true;
  });
  browserDispatch.before((context) =>
    prepareAttachmentContext(context, browseRoots, defaultCwd, (id) => threadHub.getThreadMetadata(id)),
  );
  // Any explicit turn supersedes a pending automatic recovery and starts a
  // fresh retry budget for this thread.
  browserDispatch.before((context) => {
    const { method, params } = context;
    if (
      ["turn/start", "turn/steer", "turn/interrupt"].includes(method) ||
      (method === "thread/goal/set" && params.status !== undefined && params.status !== "active") ||
      method === "thread/goal/clear"
    ) {
      const claim = autoContinueRecovery.onExplicitInput(params.threadId);
      if (["turn/start", "turn/steer"].includes(method) && claim !== undefined) recoveryClaims.set(context, claim);
    }
  });
  browserDispatch.after((context) => {
    const claim = recoveryClaims.get(context);
    if (claim === undefined) return;
    const result = context.result;
    if (isRecord(result))
      autoContinueRecovery.onSubmitted(
        context.params.threadId,
        isRecord(result.turn) ? result.turn.id : result.turnId,
        claim,
      );
  });
  browserDispatch.handle("thread/goal/set", async ({ params }) => {
    if (typeof params.threadId !== "string" || !params.threadId) throw new Error("Invalid goal thread id");
    if (
      params.objective !== undefined &&
      (typeof params.objective !== "string" || !params.objective.trim() || params.objective.length > 4000)
    )
      throw new Error("Goal objective must contain 1 to 4000 characters");
    if (params.objective === undefined && typeof params.status !== "string")
      throw new Error("Goal update requires an objective or status");
    // The editor changes only the objective; lifecycle and budgets remain
    // under Codex ownership. Native mutation provenance reflects a Save click.
    const nativeParams = {
      threadId: params.threadId,
      origin: "user",
      ...(params.objective === undefined ? { status: params.status } : { objective: params.objective.trim() }),
    };
    const result = await request("thread/goal/set", nativeParams);
    goalStore.refresh();
    return result;
  });
  const sharedSessions = installSharedSessionResolvers(
    browserDispatch,
    threadHub,
    request,
    appServerConnection.mode === "shared",
  );
  browserDispatch.after(sharedSessions.recordSubscription);
  browserDispatch.after(({ method, params }) => {
    if (method === "thread/delete" && params.threadId) threadHub.invalidateHistory(params.threadId);
  });
  browserDispatch.after(sessionObservation.recordThread);
  installProjectCatalogUpdates(
    browserDispatch,
    { projectCatalog, directoryPolicy, broadcast },
    sessionObservation.isCurrent,
  );
  browserDispatch.after(sessionObservation.recordReview);
  browserDispatch.after(sharedSessions.subscribeFromRead);
  browserDispatch.after(({ method, params, result }) => {
    if (["host/thread/history", "thread/read"].includes(method))
      goalStore.emit(threadFromResult(result)?.id || params.threadId);
  });
  browserDispatch.after(async ({ method, params, flags, result, replyExtras }) => {
    if (method !== "thread/start") return;
    const thread = threadFromResult(result);
    try {
      if (thread && !flags.pandaProjectless) {
        if (await projectVisibility.setHidden(thread.cwd || params.cwd || defaultCwd, false)) {
          broadcast({ type: "projects/visibility", ...(await projectVisibility.snapshot()) });
        }
      }
      replyExtras.projectVisibility = directoryPolicy.visibility(await projectVisibility.snapshot());
    } catch (error) {
      // A completed creation must not look like a failed RPC and be retried.
      console.error("[panda-force] could not restore project visibility:", error);
    }
  });
  browserDispatch.after(({ method, params }) => {
    if (["thread/resume", "thread/queue/add", "thread/queue/list"].includes(method))
      void recoverMessageQueue(params.threadId);
  });

  async function dispatchBrowserMessage(input: unknown, receiptScope?: string) {
    let message = browserEnvelope(input);
    if (
      attachmentStorage &&
      ["turn/start", "turn/steer", "thread/queue/add"].includes(message?.method) &&
      Array.isArray(message.params?.input)
    ) {
      message = {
        ...message,
        params: { ...message.params, input: await attachmentStorage.prepareInput(message.params.input) },
      };
    }
    const reply = await browserDispatch.dispatch(message, receiptScope);
    return presentBrowserData(browserSessionReply(message, reply));
  }

  return dispatchBrowserMessage;
}

function browserSessionReply(
  message: ReturnType<typeof browserEnvelope>,
  reply: Awaited<ReturnType<ReturnType<typeof createBrowserDispatch>["dispatch"]>>,
) {
  if (reply.type !== "rpc/result" || !("result" in reply)) return reply;
  return { ...reply, result: presentSessionResult(message.method, message.params, reply.result) };
}
