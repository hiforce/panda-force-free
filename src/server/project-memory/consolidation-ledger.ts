import { digest, type MemoryEvidence } from "./records.js";
import { describeMemory } from "./projection.js";
import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
export const ledgerKind = "memory-consolidation-log";
export type Change = {
  kind: "merge" | "replace" | "archive" | "conflict";
  ids: string[];
  signature: string;
  value: string;
  reason: string;
  duplicate: boolean;
};
export type Batch = {
  id: string;
  changes: Change[];
  created: number;
  applied?: number;
  undone?: number;
  automatic?: boolean;
  reviewed?: boolean;
  policy: number;
};
export type Groups = Map<string, MemoryEvidence[]>;

export function fingerprint(groups: Groups, ids: string[]) {
  return digest(
    ids.map((id) => [
      id,
      groups
        .get(id)
        ?.map((r) => digest([r.id, r.value, r.recordedAt, r.generation, r.confirmations, r.annotations, r.title]))
        .sort(),
    ]),
  );
}
export function consolidate(groups: Groups, change: Change) {
  const [target, ...others] = change.ids;
  if (!target || !change.ids.every((id) => groups.has(id)) || fingerprint(groups, change.ids) !== change.signature)
    return false;
  const first = groups.get(target)![0]!;
  if (change.kind === "archive") groups.delete(target);
  else {
    const combined = change.ids.flatMap((id) =>
      groups.get(id)!.map((row) => ({
        ...row,
        projectedFrom: row.projectedFrom ?? row.value,
        key: first.key,
        scope: first.scope,
        value: change.value,
        title: first.title,
        annotations: first.annotations,
      })),
    );
    groups.set(target, combined);
  }
  for (const id of others) groups.delete(id);
  return true;
}
export function replay(groups: Groups, history: Batch[], at = Infinity) {
  const effective = new Map<string, MemoryEntry[][]>();
  for (const batch of history.sort((a, b) => (a.applied ?? 0) - (b.applied ?? 0))) {
    if (!batch.applied || batch.applied > at || (batch.undone && batch.undone <= at)) continue;
    const previous: MemoryEntry[][] = [];
    for (const change of batch.changes) {
      const before = change.ids.flatMap((id) => (groups.has(id) ? [describeMemory(id, groups.get(id)!)] : []));
      previous.push(consolidate(groups, change) ? before : []);
    }
    effective.set(batch.id, previous);
  }
  return effective;
}
