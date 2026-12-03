import {
  bridgeErrorCode,
  createBridgeError,
  INPUT_PREPARATION_DISCONNECTED,
  INPUT_PREPARATION_TIMEOUT,
  nativeConnectionLost,
} from "../../shared/bridge-errors.js";
import { isRecord } from "../../shared/records.js";
import type { RpcRecord, RpcRequest } from "../../shared/rpc-types.js";

interface SharedInputConnection {
  request: RpcRequest;
  getThreadMetadata(threadId: string): Promise<{ id: string }>;
}

interface PreparedInput extends RpcRecord {
  thread: RpcRecord & { id: string };
}

function preparedThread(value: unknown, threadId: string): value is PreparedInput {
  return isRecord(value) && isRecord(value.thread) && value.thread.id === threadId;
}

export async function isSharedThreadLoaded(
  request: RpcRequest,
  threadId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  let cursor: string | undefined;
  const cursors = new Set<string>();
  do {
    signal?.throwIfAborted();
    const page = await request("thread/loaded/list", { limit: 100, ...(cursor ? { cursor } : {}) });
    if (
      !isRecord(page) ||
      !Array.isArray(page.data) ||
      page.data.some((id: unknown) => typeof id !== "string") ||
      (page.nextCursor != null && typeof page.nextCursor !== "string")
    )
      throw new Error("Shared loaded thread list unavailable");
    if (page.data.includes(threadId)) return true;
    cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    if (cursor) {
      if (cursors.has(cursor)) throw new Error("Shared loaded thread list cursor repeated");
      cursors.add(cursor);
    }
  } while (cursor);
  return false;
}

// Preparing input must not hydrate a journal for a thread the shared daemon
// already owns. turn/start and turn/steer still enforce native writer policy.
export async function prepareSharedInput(
  { request, getThreadMetadata }: SharedInputConnection,
  params: RpcRecord,
  signal?: AbortSignal,
): Promise<PreparedInput> {
  const { threadId } = params;
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  const loaded = await isSharedThreadLoaded(request, threadId, signal);
  signal?.throwIfAborted();
  if (loaded) {
    const result = {
      thread: { ...(await getThreadMetadata(threadId)), canAcceptDirectInput: true },
      pandaAlreadyLoaded: true,
    };
    if (!preparedThread(result, threadId)) throw new Error("Shared thread preparation returned the wrong thread");
    return result;
  }
  const result = await request("thread/resume", { ...params, excludeTurns: true });
  if (!preparedThread(result, threadId)) throw new Error("Shared thread preparation returned the wrong thread");
  return result;
}

// Keep preparation and input on the same engine connection and browser request.
export async function submitPreparedInput(
  {
    request,
    getThreadMetadata,
    recordPrepared,
    markSubscribed,
    subscribeLoaded,
  }: SharedInputConnection & {
    recordPrepared(value: PreparedInput): void;
    markSubscribed(threadId: string): void;
    subscribeLoaded(threadId: string, confirmLoaded?: () => Promise<boolean>, signal?: AbortSignal): Promise<void>;
  },
  method: string,
  params: RpcRecord,
  preparationTimeoutMs = 10_000,
) {
  if (!["turn/start", "turn/steer"].includes(method)) throw new Error("Unsupported prepared input operation");
  const { threadId } = params;
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  // Only preparation is bounded here. A timeout after dispatch cannot prove that the input was rejected.
  const scope = new AbortController();
  const expired = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = createBridgeError("Conversation preparation exceeded its deadline", INPUT_PREPARATION_TIMEOUT);
    scope.abort(error);
    expired.reject(error);
  }, preparationTimeoutMs);
  try {
    const prepare = async () => {
      const prepared = await prepareSharedInput({ request, getThreadMetadata }, { threadId }, scope.signal);
      scope.signal.throwIfAborted();
      recordPrepared(prepared);
      if (prepared.pandaAlreadyLoaded) await subscribeLoaded(threadId, undefined, scope.signal);
      else markSubscribed(threadId);
    };
    await Promise.race([prepare(), expired.promise]);
  } catch (error) {
    if (nativeConnectionLost(bridgeErrorCode(error)))
      throw createBridgeError(
        "The conversation connection closed before input was sent",
        INPUT_PREPARATION_DISCONNECTED,
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return request(method, params);
}

// Queue/automatic recovery needs only the latest turn's status and error. A
// thread/read here would reintroduce a full journal scan after every queue poll.
export async function readSharedRecoveryState(request: RpcRequest, threadId: unknown) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  const result = await request("thread/turns/list", {
    threadId,
    limit: 1,
    sortDirection: "desc",
    itemsView: "summary",
  });
  if (!isRecord(result) || !Array.isArray(result.data)) throw new Error("Shared thread state unavailable");
  return { thread: { id: threadId, turns: result.data } };
}
