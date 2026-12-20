import { isRecord } from "../../shared/records.js";
import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import { organizationEvidenceExcerpt } from "./model-review.js";
import { memoryCredentialPattern, memoryControlPattern } from "./rules.js";
import { fingerprint, type Groups, type Change, type Batch } from "./consolidation-ledger.js";
import { describeMemory, projectMemories } from "./projection.js";
export function candidates(groups: Groups, start: number, size = 32) {
  const rows = projectMemories(groups).filter(
    (e) =>
      e.state === "active" &&
      !e.event &&
      !e.episode &&
      !e.team &&
      e.value &&
      e.value.length <= 800 &&
      organizationEvidenceExcerpt(e.value) &&
      organizationEvidenceExcerpt([e.title, e.scope, ...(e.annotations?.path ?? [])].join(" ")),
  );
  const topic = (e: MemoryEntry) => [e.scope, ...(e.annotations?.path ?? []), e.title ?? e.key].join("/");
  rows.sort((a, b) => topic(a).localeCompare(topic(b)) || a.id.localeCompare(b.id));
  const cursor = start < rows.length ? start : 0;
  // Reserve space for related facts under different model-assigned paths.
  const entries = rows.slice(cursor, cursor + size);
  if (rows.length > size) {
    const labels = (e: MemoryEntry) =>
      [e.title, ...(e.annotations?.aliases ?? []), ...(e.annotations?.keywords ?? [])].flatMap((x) =>
        x ? [x.normalize("NFKC").toLowerCase()] : [],
      );
    const frequency = new Map<string, number>();
    for (const row of rows) for (const term of labels(row)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    const wanted = new Set(entries.flatMap(labels));
    const values = new Set(entries.map((e) => e.value));
    const scopes = new Set(entries.map((e) => e.scope));
    const extra = rows
      .filter((e) => !entries.includes(e) && scopes.has(e.scope))
      .map((e) => ({
        e,
        score:
          (values.has(e.value) ? 2 : 0) +
          labels(e).reduce((sum, key) => sum + (wanted.has(key) ? 1 / frequency.get(key)! : 0), 0),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.floor(size / 4));
    entries.push(...extra.map((x) => x.e));
  }
  return {
    entries,
    through: Math.min(rows.length, cursor + size),
    next: cursor + size >= rows.length ? 0 : cursor + size - Math.max(1, Math.floor(size / 8)),
    input: entries.map((e, id) => ({
      id,
      title: e.title,
      scope: e.scope,
      path: e.annotations?.path,
      value: e.value,
      recordedAt: e.recordedAt,
    })),
  };
}
function safe(s: unknown, limit: number): s is string {
  return (
    typeof s === "string" &&
    s.length <= limit &&
    !memoryControlPattern.test(s) &&
    !memoryCredentialPattern.test(s) &&
    !!organizationEvidenceExcerpt(s)
  );
}
export function parseChanges(raw: unknown, entries: MemoryEntry[], groups: Groups) {
  if (!isRecord(raw) || !Array.isArray(raw.changes) || raw.changes.length > 12)
    throw Error("Invalid consolidation plan");
  const changes: Change[] = [];
  const used = new Set<string>();
  for (const item of raw.changes) {
    if (!isRecord(item) || !Array.isArray(item.ids) || !safe(item.reason, 360)) continue;
    const kind = item.kind;
    if (kind !== "merge" && kind !== "replace" && kind !== "archive" && kind !== "conflict") continue;
    if (kind === "archive" ? item.ids.length !== 1 : item.ids.length < 2 || item.ids.length > 8) continue;
    const members = item.ids
      .map((i: unknown) => (typeof i === "number" && Number.isInteger(i) ? entries[i] : undefined))
      .filter((e): e is MemoryEntry => !!e);
    const first = members[0];
    if (!first || members.length !== item.ids.length || members.some((e) => used.has(e.id) || e.scope !== first.scope))
      continue;
    const ids = members.map((e) => e.id);
    if (new Set(ids).size !== ids.length) continue;
    const value = kind === "archive" || kind === "conflict" ? "" : item.value === null ? first.value : item.value;
    if (typeof value !== "string" || ((kind === "merge" || kind === "replace") && !safe(value, 800))) continue;
    const duplicate =
      kind === "merge" &&
      !!first.title &&
      members.every(
        (e) =>
          e.value === value &&
          e.title === first.title &&
          JSON.stringify(e.annotations?.path) === JSON.stringify(first.annotations?.path) &&
          !e.annotations?.core &&
          !e.confirmations &&
          !e.manual?.length &&
          !e.packages?.length,
      );
    ids.forEach((id) => used.add(id));
    changes.push({ kind, ids, signature: fingerprint(groups, ids), reason: item.reason, value, duplicate });
  }
  if (raw.changes.length && !changes.length) throw Error("No valid consolidation actions");
  return changes;
}

// Recheck only ordinary facts. Do not send history, source messages or internal keys.
export function verificationQueue(batches: Batch[], groups: Groups) {
  const checks: Change[] = [];
  const reviewed: string[] = [];
  const proposals: unknown[] = [];
  for (const batch of batches) {
    if (batch.reviewed) continue;
    if (checks.length && checks.length + batch.changes.length > 6) break;
    reviewed.push(batch.id);
    for (const c of batch.changes) {
      if (c.kind !== "merge") continue;
      const entries = c.ids.map((id) => describeMemory(id, groups.get(id)!));
      if (
        entries.some(
          (e) =>
            e.annotations?.core ||
            e.confirmations ||
            e.manual?.length ||
            e.packages?.length ||
            e.state !== "active" ||
            e.team ||
            e.episode ||
            e.event ||
            !e.value ||
            !safe(e.value, 800) ||
            !organizationEvidenceExcerpt([e.title, e.scope, ...(e.annotations?.path ?? [])].join(" ")),
        )
      )
        continue;
      const before = entries.map((e) => ({
        title: e.title,
        path: e.annotations?.path,
        scope: e.scope,
        value: e.value,
        recordedAt: e.recordedAt,
      }));
      proposals.push({ index: checks.length, before, after: { ...before[0], value: c.value } });
      checks.push(c);
    }
  }
  return { checks, reviewed, proposals };
}
export function verifiedChanges(raw: unknown, checks: Change[]) {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.approved) ||
    raw.approved.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= checks.length)
  )
    return [];
  const approved = new Set(raw.approved);
  return checks.filter((_, i) => approved.has(i));
}
