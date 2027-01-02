import { LEGACY_RUNTIME_ID } from "../../shared/harness/descriptor.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { MemoryPolicy } from "../../shared/project-memory/contracts.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import type { HarnessSnapshotReads } from "./api.js";

export const LEGACY_CODEX_RUNTIME_ID = LEGACY_RUNTIME_ID;

export interface LegacySelectionInput {
  activeThreadId: string | undefined;
  selectedRuntimeId: string;
  memoryModeSelected?: boolean;
  runtime?: HarnessRuntimeView;
}

/** Resolves the active Harness runtime view across managed conversations, legacy native threads, and new drafts. */
export function selectConversationRuntime(
  catalog: HarnessCatalog | null,
  thread: string | { id: string; threadSettings?: { runtimeContext?: string } } | null | undefined,
  selected: string,
  snapshots: Pick<HarnessSnapshotReads, "get">,
): HarnessRuntimeView | undefined {
  const threadId = typeof thread === "string" ? thread : thread?.id;
  const summaryContext = typeof thread === "string" ? undefined : thread?.threadSettings?.runtimeContext;
  const id = harnessId(threadId);
  const runtimeId = id
    ? (snapshots.get(id)?.conversation.runtimeId ??
      (summaryContext?.startsWith("harness:") ? summaryContext.slice(8) : undefined))
    : threadId
      ? LEGACY_CODEX_RUNTIME_ID
      : selected || catalog?.defaultRuntimeId;
  return catalog?.runtimes.find((entry) => entry.id === runtimeId);
}

/** Maps a thread reference to its model-catalog context, keeping legacy native threads on the Codex context. */
export function legacySessionModelContext(
  threadId: string,
  snapshots: Pick<HarnessSnapshotReads, "get">,
): string | null {
  const id = harnessId(threadId);
  if (!id) return LEGACY_CODEX_RUNTIME_ID;
  const runtimeId = snapshots.get(id)?.conversation.runtimeId;
  return runtimeId ? `harness:${runtimeId}` : null;
}

export function defaultConversationRuntimeId(selected: string, catalog: HarnessCatalog | null): string {
  return selected || catalog?.defaultRuntimeId || LEGACY_CODEX_RUNTIME_ID;
}

/** Controls (permissions and runtime context) stay native for legacy threads and default Codex new drafts. */
export function isManagedConversationControls({ activeThreadId, selectedRuntimeId }: LegacySelectionInput): boolean {
  return (
    Boolean(harnessId(activeThreadId)) ||
    (!activeThreadId && Boolean(selectedRuntimeId) && selectedRuntimeId !== LEGACY_CODEX_RUNTIME_ID)
  );
}

/** Model synchronization uses managed Harness models for managed threads, private/memory starts, or non-Codex drafts. */
export function isManagedModelSync({
  activeThreadId,
  selectedRuntimeId,
  memoryModeSelected = false,
}: LegacySelectionInput): boolean {
  return (
    Boolean(harnessId(activeThreadId)) ||
    memoryModeSelected ||
    (!activeThreadId && Boolean(selectedRuntimeId) && selectedRuntimeId !== LEGACY_CODEX_RUNTIME_ID)
  );
}

export function isManagedHarnessAvailable({
  activeThreadId,
  runtime,
  memoryModeSelected = false,
}: LegacySelectionInput): boolean {
  return (
    Boolean(harnessId(activeThreadId)) ||
    memoryModeSelected ||
    (runtime !== undefined && runtime.id !== LEGACY_CODEX_RUNTIME_ID && runtime.status === "ready")
  );
}

export function conversationModelContext(input: LegacySelectionInput): string {
  const managedId = harnessId(input.activeThreadId);
  return isManagedConversationControls(input)
    ? `harness:${input.runtime?.id || `pending:${managedId}`}`
    : LEGACY_CODEX_RUNTIME_ID;
}

/**
 * Encapsulates legacy native Codex thread/start fallback: only non-private default Codex starts
 * in personal space or projects with memory disabled fall through to native Codex RPC.
 */
export async function shouldFallbackToLegacyStart(
  api: Pick<ReturnType<typeof runtimeRequest>, never> & (<T>(path: string) => Promise<T>),
  input: {
    runtimeId: string;
    projectId: unknown;
    privateStart: unknown;
  },
): Promise<boolean> {
  if (input.privateStart || input.runtimeId !== LEGACY_CODEX_RUNTIME_ID) return false;
  if (typeof input.projectId !== "string" || !input.projectId || input.projectId === "personal") return true;
  const memory = await api<MemoryPolicy>(`/api/projects/${encodeURIComponent(input.projectId)}/memory-policy`);
  return !memory.write && !memory.recall;
}
