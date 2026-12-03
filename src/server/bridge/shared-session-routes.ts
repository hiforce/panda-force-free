import { reportDiagnostic } from "../../shared/diagnostics.js";
import { isRecord } from "../../shared/records.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import type { SessionHistory, SessionObservation } from "../conversation-history/ports.js";
import { threadFromResult } from "../protocol/native.js";
import type { createBrowserDispatch, DispatchContext } from "./browser-dispatch.js";
import { isSharedThreadLoaded, prepareSharedInput, submitPreparedInput } from "./shared-input.js";

export function observeBrowserSessions(
  dispatch: Pick<ReturnType<typeof createBrowserDispatch>, "before">,
  observe: SessionHistory["observeNativeThreadState"],
  remember: (thread: NonNullable<ReturnType<typeof threadFromResult>>) => void,
) {
  const observations = new WeakMap<DispatchContext, SessionObservation>();
  dispatch.before((context) => {
    observations.set(context, observe());
  });
  return {
    isCurrent: (context: DispatchContext) => observations.get(context)?.isCurrent() === true,
    recordThread(context: DispatchContext) {
      const observation = observations.get(context);
      if (!observation?.isCurrent()) return;
      const thread = threadFromResult(context.result);
      if (thread) remember(thread);
      observation.recordPaths(context.result, context.method);
    },
    recordReview(context: DispatchContext) {
      observations.get(context)?.recordReview(context.method, context.params, context.result);
    },
  };
}

export function installSharedSessionResolvers(
  dispatch: Pick<ReturnType<typeof createBrowserDispatch>, "resolve">,
  history: Pick<
    SessionHistory,
    | "getThreadMetadata"
    | "readConversationHistory"
    | "readBrowserThread"
    | "readBrowserTurns"
    | "readLiveThread"
    | "observeNativeThreadState"
    | "markSubscribed"
    | "subscribeSharedThread"
  >,
  request: RpcRequest,
  shared: boolean,
) {
  dispatch.resolve("host/thread/history", ({ params }) => history.readConversationHistory(params));
  dispatch.resolve("thread/read", ({ params }) => (shared ? history.readBrowserThread(params) : undefined));
  dispatch.resolve("thread/turns/list", ({ params }) =>
    shared && params.itemsView === "full" ? history.readBrowserTurns(params) : undefined,
  );
  dispatch.resolve("host/thread/live", ({ params }) => history.readLiveThread(params.threadId));
  dispatch.resolve("thread/resume", ({ params, flags }) =>
    shared && (flags.pandaPrepareInput === true || params.excludeTurns === true)
      ? prepareSharedInput({ request, getThreadMetadata: history.getThreadMetadata }, params)
      : undefined,
  );
  for (const method of ["turn/start", "turn/steer"])
    dispatch.resolve(method, ({ params, flags }) => {
      if (flags.pandaPrepareInput !== true) return undefined;
      const observation = history.observeNativeThreadState();
      return submitPreparedInput(
        {
          request,
          getThreadMetadata: history.getThreadMetadata,
          recordPrepared: observation.recordPaths,
          markSubscribed: history.markSubscribed,
          subscribeLoaded: history.subscribeSharedThread,
        },
        method,
        params,
      );
    });
  return {
    async subscribeFromRead({ method, params, result }: DispatchContext) {
      if (!shared || (method !== "host/thread/history" && method !== "thread/read")) return;
      const thread = threadFromResult(result);
      if (!thread || thread.id !== params.threadId) return;
      const active = isRecord(thread.status) && thread.status.type === "active";
      if (!active && thread.canAcceptDirectInput !== true) return;
      // Cached metadata can stay active after the native thread has stopped and unloaded.
      await history
        .subscribeSharedThread(thread.id, () => isSharedThreadLoaded(request, thread.id))
        .catch((error) => reportDiagnostic("history.subscribe", error));
    },
    recordSubscription({ method, params, result }: DispatchContext) {
      if (!shared || (method !== "thread/start" && method !== "thread/resume") || !isRecord(result)) return;
      const thread = threadFromResult(result);
      if (!thread) return;
      if (result.pandaAlreadyLoaded === true) {
        if (thread.id === params.threadId) return history.subscribeSharedThread(thread.id);
        return;
      }
      history.markSubscribed(thread.id);
    },
  };
}
