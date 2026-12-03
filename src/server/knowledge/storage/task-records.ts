import type { SavedSourceKind } from "../../../shared/content-sources/contracts.js";
import { KNOWLEDGE_LIMITS, type KnowledgeReceipt } from "../../../shared/knowledge/tasks.js";
import { KnowledgeTaskError, type KnowledgeTaskPosition, type KnowledgeTaskRow } from "../tasks/contracts.js";

export type StoredTask = Omit<KnowledgeTaskRow, "result"> & {
  result: string | null;
  ruleDocument?: string | null;
  ruleKind?: SavedSourceKind | null;
  ruleVersion?: string;
  ruleRevision?: number;
  ruleManual?: number;
};

export function decodeTask(value: StoredTask): KnowledgeTaskRow {
  const { ruleDocument, ruleKind, ruleVersion, ruleRevision, ruleManual, ...task } = value;
  return {
    ...task,
    result: task.result === null ? null : (JSON.parse(task.result) as KnowledgeReceipt),
    ...(ruleDocument
      ? {
          origin: {
            kind: "rule" as const,
            ...(ruleKind === "web" || ruleKind === "slides"
              ? { sourceId: ruleDocument, sourceKind: ruleKind }
              : { documentId: ruleDocument }),
            version: ruleVersion!,
            policyRevision: ruleRevision!,
            manual: ruleManual === 1,
          },
        }
      : {}),
  };
}

export function validateTaskPageLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > KNOWLEDGE_LIMITS.pageSize)
    throw new KnowledgeTaskError("invalidInput");
}

export function taskPage<Row extends StoredTask>(
  rows: Row[],
  limit: number,
  watermark: KnowledgeTaskPosition["watermark"],
  decode: (row: Row) => KnowledgeTaskRow = decodeTask,
) {
  const hasMore = rows.length > limit;
  const visible = hasMore ? rows.slice(0, limit) : rows;
  const last = visible.at(-1);
  return {
    tasks: visible.map(decode),
    next: hasMore && last ? { createdAt: last.createdAt, id: last.id, watermark } : null,
  };
}
