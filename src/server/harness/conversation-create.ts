import { createHash, randomUUID } from "node:crypto";
import { HarnessError, type HarnessHistoryEvent, type HarnessPermissionMode } from "../../shared/harness/contracts.js";
import { key, validId, type HarnessConversationOptions, type StoredConversation } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import type { HarnessImportedMessage } from "./ports.js";
import { decode } from "./records.js";
import type { HarnessPrincipal } from "./registry.js";

export interface HarnessConversationInput {
  runtimeId?: string;
  permissionMode?: HarnessPermissionMode;
  projectId?: string | null;
  cwd?: string;
  title?: string;
  requestId?: string;
  memoryPrivate?: boolean;
  history?: HarnessImportedMessage[];
  source?: StoredConversation["source"];
  nativeImport?: true;
  nativeImportFingerprint?: string;
}

/** Validate the selected runtime and preserve the original creation receipt and history bytes. */
export async function createHarnessConversation(
  options: Pick<HarnessConversationOptions, "registry" | "workspace" | "metadata">,
  records: Pick<HarnessConversationStore, "permissionMode" | "now" | "write">,
  principal: HarnessPrincipal,
  input: HarnessConversationInput,
) {
  const catalog = await options.registry.catalog(principal),
    runtimeId = input.runtimeId || catalog.defaultRuntimeId;
  await options.registry.require(principal, runtimeId);
  const permissionMode = await records.permissionMode(principal, runtimeId, input.permissionMode ?? "ask");
  const projectId = input.projectId ?? null,
    cwd = await options.workspace(principal, {
      projectId,
      cwd: input.cwd,
      preserveSourceDirectory: input.history !== undefined,
    });
  if (
    input.requestId !== undefined &&
    (!validId(input.requestId) || input.history !== undefined || input.source !== undefined || input.nativeImport)
  )
    throw new HarnessError("invalidInput");
  const now = records.now();
  const digest = input.requestId
    ? createHash("sha256")
        .update(JSON.stringify([principal.owner, input.requestId, "conversation-create"]))
        .digest("hex")
    : null;
  const id = digest
    ? [
        digest.slice(0, 8),
        digest.slice(8, 12),
        "5" + digest.slice(13, 16),
        "a" + digest.slice(17, 20),
        digest.slice(20, 32),
      ].join("-")
    : randomUUID();
  const creationRequest = digest
    ? createHash("sha256")
        .update(
          JSON.stringify([
            projectId,
            input.runtimeId ?? null,
            input.cwd ?? null,
            input.permissionMode ?? "ask",
            input.title ?? "",
            input.memoryPrivate === true,
          ]),
        )
        .digest("hex")
    : undefined;
  const conversation: StoredConversation = {
    id,
    owner: principal.owner,
    projectId,
    cwd,
    title: (input.title || "").slice(0, 160),
    runtimeId,
    permissionMode,
    revision: 0,
    lastSeq: 0,
    historyBytes: 0,
    activeRunId: null,
    bindings: [],
    permissions: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...(creationRequest ? { creationRequest } : {}),
    ...(input.memoryPrivate ? { memoryPrivate: true } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.nativeImport ? { nativeImport: true, nativeImportFingerprint: input.nativeImportFingerprint } : {}),
  };
  const imported = input.history ?? [];
  if (
    imported.length > 2000 ||
    Buffer.byteLength(JSON.stringify(imported)) > 512 * 1024 ||
    imported.some((message) => !["user", "assistant", "tool"].includes(message.role))
  )
    throw new HarnessError("contextTooLarge", 413);
  const replay = await options.metadata.transaction(async (tx) => {
    if (creationRequest) {
      const previous = decode<StoredConversation>(await tx.get(key(id)));
      if (previous) {
        if (previous.owner !== principal.owner || previous.creationRequest !== creationRequest)
          throw new HarnessError("conflict", 409);
        return true;
      }
    }
    const events: HarnessHistoryEvent[] = imported.map((message) => {
      const seq = ++conversation.lastSeq;
      return {
        type: "message",
        seq,
        message: {
          ...message,
          id: message.id ?? randomUUID(),
          seq,
          runId: message.runId ?? `import:${seq}`,
          runtimeId: "import",
          model: null,
          attachments: [],
          status: "complete",
          createdAt: message.createdAt ?? 0,
          sourceTimestampKnown: message.createdAt !== undefined,
        },
      };
    });
    await records.write(tx, conversation, events);
    return false;
  });

  return { id, projectId, replay };
}
