import { harnessId } from "../../shared/engine/session-reference.js";
import type { HarnessConversation, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { harnessSummary, type harnessPresentation } from "../../shared/harness/presentation.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { MemoryRemovalImpact } from "../../shared/project-memory/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ComposerMemoryMode, HarnessBrowserBoundary } from "../contracts/harness.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import {
  conversationsPath,
  createdHarnessThread,
  type HarnessSnapshot,
  type HarnessSnapshotReads,
  type foregroundSnapshots,
} from "./api.js";
import { shouldFallbackToLegacyStart } from "./legacy-codex-adapter.js";
import type { HarnessPermissionPreferences } from "./permission-preferences.js";
import type { HarnessTurnCommands } from "./turn-commands.js";

type NextRpc = Parameters<HarnessBrowserBoundary["rpc"]>[2];
type Params = Parameters<HarnessBrowserBoundary["rpc"]>[1];
type ReadMethod = "thread/read" | "thread/resume" | "host/thread/history" | "host/thread/live";

interface ConversationRpcPorts {
  api: ReturnType<typeof runtimeRequest>;
  t: Translate;
  snapshots: HarnessSnapshotReads;
  foreground?: ReturnType<typeof foregroundSnapshots>;
  memoryMode: ComposerMemoryMode;
  permissions: Pick<HarnessPermissionPreferences, "forNewConversation">;
  turns: Pick<HarnessTurnCommands, "send">;
  present(snapshot: HarnessSnapshot): ReturnType<typeof harnessPresentation>;
  readSignal(): AbortSignal;
  runtime(): HarnessRuntimeView | undefined | Promise<HarnessRuntimeView | undefined>;
  modelCatalog(value: HarnessRuntimeView): Promise<unknown>;
  canStart(): boolean;
  startRuntime(): string;
  sync(): void;
  deleted(id: string): void;
}

async function listConversations(
  read: () => Promise<{ conversations: HarnessConversation[] }>,
  params: Params,
  next: NextRpc,
) {
  if (params.cursor) return next();
  const [native, managed] = await Promise.allSettled([next(), read()]);
  if (managed.status === "rejected") {
    if (native.status === "fulfilled") return native.value;
    throw managed.reason;
  }
  const result =
    native.status === "fulfilled" && isRecord(native.value) ? native.value : { data: [], nextCursor: null };
  return {
    ...result,
    data: [...managed.value.conversations.map(harnessSummary), ...(Array.isArray(result.data) ? result.data : [])].sort(
      (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0),
    ),
  };
}

async function startConversation(ports: ConversationRpcPorts, params: Params, next: NextRpc) {
  const { api, memoryMode, permissions, snapshots } = ports;
  const projectId = params.pandaProjectId;
  const privateStart = memoryMode.startSelection(projectId);
  const runtimeId = ports.startRuntime();
  const preference = permissions.forNewConversation();
  if (await shouldFallbackToLegacyStart(api, { runtimeId, projectId, privateStart })) return next();
  const result = await api<HarnessSnapshot>(conversationsPath, "POST", {
    runtimeId,
    ...(privateStart ? { memoryPrivate: true } : {}),
    cwd: params.cwd,
    projectId,
    permissionMode: preference.mode(),
  });
  snapshots.remember(result);
  preference.committed();
  if (privateStart) memoryMode.started(privateStart);
  ports.sync();
  return createdHarnessThread(result);
}

async function readConversation(ports: ConversationRpcPorts, id: string, method: ReadMethod, params: Params) {
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const result = await (ports.foreground && !cursor
    ? ports.foreground.read(id)
    : ports.snapshots.read(id, cursor, ports.readSignal()));
  const thread = ports.present(result);
  ports.sync();
  if (method === "host/thread/live") {
    return {
      thread,
      active: !!result.conversation.activeRunId,
      turn: thread.turns.at(-1) ?? null,
      tokenUsage: thread.tokenUsage,
    };
  }
  if (method === "host/thread/history") {
    return {
      thread,
      history: {
        ...thread.history,
        mode: params.cursor || params.revision ? "delta" : "snapshot",
        reset: !params.cursor && !params.revision,
        preserveOlderPages: !params.cursor && !!params.revision,
        turns: thread.turns,
        oldestItemId: thread.turns[0]?.items[0]?.id ?? null,
      },
    };
  }
  return { thread };
}

async function memoryRemovalImpact(api: ConversationRpcPorts["api"], path: string) {
  try {
    return await api<MemoryRemovalImpact>(`${path}/memory-removal-impact`);
  } catch (error) {
    if (isRecord(error) && error.code === "notFound") return null;
    throw error;
  }
}

async function dispatchManagedConversation(ports: ConversationRpcPorts, id: string, method: string, params: Params) {
  const { api } = ports;
  const path = `${conversationsPath}/${id}`;
  switch (method) {
    case "host/thread/memoryRemovalImpact":
      return memoryRemovalImpact(api, path);
    case "thread/delete": {
      const query =
        typeof params.memoryImpact === "string" ? "?" + new URLSearchParams({ memoryImpact: params.memoryImpact }) : "";
      await api(path + query, "DELETE");
      ports.snapshots.forget(id);
      ports.deleted(id);
      return {};
    }
    case "thread/read":
    case "thread/resume":
    case "host/thread/history":
    case "host/thread/live":
      return readConversation(ports, id, method, params);
    case "turn/start":
    case "turn/steer":
      return ports.turns.send(id, params, method === "turn/steer");
    case "turn/interrupt":
      return api(`${path}/cancel`, "POST", { expectedTurnId: params.turnId });
    case "thread/name/set":
      return { thread: ports.present(await api<HarnessSnapshot>(path, "PATCH", { title: params.name })) };
    case "thread/goal/get":
      return { goal: null };
    case "thread/queue/list":
      return { data: [] };
    default:
      throw Error(ports.t("harness.errorCapabilityUnavailable"));
  }
}

/** Maps browser RPC calls to conversation operations while retaining native fallbacks. */
export function createHarnessConversationRpc(ports: ConversationRpcPorts): HarnessBrowserBoundary["rpc"] {
  let pending: Promise<{ conversations: HarnessConversation[] }> | undefined;
  const read = () =>
    (pending ??= ports
      .api<{ conversations: HarnessConversation[] }>(conversationsPath, "GET", undefined, ports.readSignal())
      .finally(() => {
        pending = undefined;
      }));
  return async (method, params, next) => {
    if (method === "model/list") {
      const value = await ports.runtime();
      if (value) return ports.modelCatalog(value);
    }
    if (method === "thread/list") return listConversations(read, params, next);
    if (method === "thread/start" && ports.canStart()) return startConversation(ports, params, next);
    const id = harnessId(params.threadId);
    if (!id) return next();
    const result = dispatchManagedConversation(ports, id, method, params);
    if (method.startsWith("turn/") || method === "thread/name/set" || method === "thread/delete")
      return result.finally(() => ports.foreground?.invalidate(id));
    return result;
  };
}
