import { isProjectMemoryScope, type MemoryEntry } from "../../shared/project-memory/contracts.js";
import type { MemoryEvidence, MemoryOrder, MemoryRecall } from "./records.js";
import { compareMemoryOrder, entryId, entryVersion } from "./records.js";
import { memoryEvent } from "./graph/temporal.js";
import { applyConfirmations } from "./priority.js";
import { memoryKey } from "./rules.js";

export function groupMemoryEvidence(
  evidence: readonly MemoryEvidence[],
  replacements: ReadonlyMap<string, MemoryOrder>,
): Map<string, MemoryEvidence[]> {
  const signals: MemoryEvidence[] = [];
  const groups = new Map<string, MemoryEvidence[]>();
  for (const row of evidence) {
    const id = entryId(row.key, row.scope);
    const replacement = replacements.get(id);
    if (replacement && row.recordedAt < replacement.recordedAt) continue;
    if (row.reinforces) {
      signals.push(row);
      continue;
    }
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }

  applyConfirmations(groups, signals);
  return groups;
}

function episodeTitle(value: string) {
  const characters = Array.from(value.replace(/\s+/gu, " ").trim());
  return characters.length > 48 ? characters.slice(0, 48).join("") + "…" : characters.join("");
}

export function describeMemory(
  id: string,
  evidence: readonly MemoryEvidence[],
): MemoryEntry & { state: "active" | "conflict" } {
  const current = [...evidence].sort(compareMemoryOrder);
  const first = current[0]!;
  const title = current.findLast((row) => row.title)?.title ?? (first.episode ? episodeTitle(first.value) : undefined);
  const annotated = current.findLast(({ annotations }) => annotations !== undefined);
  const event = memoryEvent(current);
  const value = event?.latest.value ?? first.value;
  // Keep the stored version for citations and indexes when older summaries echoed a date label.
  const display =
    first.sourceRole === "assistant"
      ? value.replace(/^(\[AI \d{4}-\d{2}-\d{2}\] )(?:\[AI \d{4}-\d{2}-\d{2}\] )+/u, "$1")
      : value;
  const conflict = !event && current.some((row) => row.value !== value);
  const sourceOrder = event?.newestFirst ?? current;
  const packages = [...new Set(current.flatMap((row) => (row.packageId ? [row.packageId] : [])))];
  return {
    id,
    key: first.key,
    ...(title ? { title } : {}),
    ...(annotated?.annotations ? { annotations: annotated.annotations } : {}),
    recordedAt: Math.max(current.at(-1)!.recordedAt, first.confirmedAt ?? 0),
    ...(first.confirmations ? { confirmations: first.confirmations } : {}),
    ...(first.episode ? { episode: true } : {}),
    scope: first.scope,
    state: conflict ? "conflict" : "active",
    value: conflict ? null : display,
    version: conflict ? null : entryVersion(id, value),
    ...(event ? { event: event.state } : {}),
    sources: sourceOrder.flatMap(({ conversationId, messageId }) =>
      conversationId && messageId ? [{ conversationId, messageId }] : [],
    ),
    ...(packages.length ? { packages } : {}),
    ...(current.some(({ legacy }) => legacy)
      ? { manual: current.filter(({ legacy }) => legacy).map(({ id }) => id) }
      : {}),
  };
}

export function projectMemories(groups: ReadonlyMap<string, MemoryEvidence[]>): MemoryEntry[] {
  return Array.from(groups, ([id, group]) => describeMemory(id, group)).sort(
    (left, right) => left.key.localeCompare(right.key) || left.scope.localeCompare(right.scope),
  );
}

export function projectMemoryMatcher(prompt: string) {
  const query = memoryKey(prompt.replace(/[^\p{L}\p{N}_.-]+/gu, " "));
  if (!query) return null;
  const bounded = `-${query}-`;
  return (value: string) =>
    /[\u0080-\u{10FFFF}]/u.test(value) ? query.includes(value) : bounded.includes(`-${value}-`);
}

export function matchesMemoryEntry(entry: Pick<MemoryEntry, "key" | "title">, matches: (value: string) => boolean) {
  return matches(entry.key) || (!!entry.title && matches(memoryKey(entry.title.replace(/[^\p{L}\p{N}_.-]+/gu, " "))));
}

export function matchingMemories(
  entries: readonly MemoryEntry[],
  matches: (value: string) => boolean,
  conversationId: string,
  indexed?: (entry: MemoryEntry) => boolean,
  personal?: (entry: MemoryEntry) => number,
  existing: readonly Pick<MemoryRecall, "id" | "version" | "event">[] = [],
  associations: ReadonlyMap<string, number> = new Map(),
  presentationPriority?: (entry: MemoryEntry) => number,
) {
  const exact = entries.filter((entry) => matchesMemoryEntry(entry, matches));
  const projectScope = (entry: MemoryEntry) =>
    entry.scope === "project" || (!entry.team && isProjectMemoryScope(entry.scope));
  const scopes = new Set(
    exact.filter((entry) => !projectScope(entry) && matches(entry.scope)).map((entry) => entry.key),
  );
  const defaults = new Map<string, string | null>();
  for (const entry of entries) {
    if (entry.team || !projectScope(entry)) continue;
    const value = defaults.get(entry.key);
    defaults.set(entry.key, value === undefined || value === entry.value ? entry.value : null);
  }
  const available = new Map(existing.map((reference) => [reference.id, reference]));
  const eligible = (entry: MemoryEntry) =>
    entry.state === "active" &&
    !(
      available.get(entry.id)?.version === entry.version &&
      JSON.stringify(available.get(entry.id)?.event) === JSON.stringify(entry.event)
    ) &&
    (!projectScope(entry) || entry.team || defaults.get(entry.key) !== null) &&
    (entry.team ||
      entry.packages?.length ||
      entry.manual?.length ||
      entry.sources.some((source) => source.conversationId !== conversationId));
  const authored = entries
    .flatMap((entry) => {
      if (!personal || entry.team || !eligible(entry)) return [];
      if ((presentationPriority?.(entry) ?? 0) < -0.115 && !matchesMemoryEntry(entry, matches)) return [];
      const rank = personal(entry);
      return rank < 0 ? [] : [{ entry, rank }];
    })
    .sort((a, b) => a.rank - b.rank || (presentationPriority?.(b.entry) ?? 0) - (presentationPriority?.(a.entry) ?? 0));
  const chosen = new Set<number>();
  const primary = authored.filter(({ rank }) => {
    if (chosen.has(rank)) return false;
    chosen.add(rank);
    return true;
  });
  const candidates = new Map<string, MemoryEntry>();
  function include(entry: MemoryEntry) {
    const identity = entryId(entry.key, projectScope(entry) ? "project" : entry.scope);
    if (!candidates.has(identity)) candidates.set(identity, entry);
  }
  for (const { entry } of primary) include(entry);
  for (const entry of exact) {
    if (
      eligible(entry) &&
      (!indexed || indexed(entry)) &&
      (scopes.has(entry.key) ? !projectScope(entry) && matches(entry.scope) : projectScope(entry))
    )
      include(entry);
  }
  for (const { entry } of authored) include(entry);
  const associated = entries
    .filter((entry) => eligible(entry) && associations.has(entry.id) && projectScope(entry))
    .sort(
      (left, right) =>
        associations.get(right.id)! +
        (presentationPriority?.(right) ?? 0) -
        (associations.get(left.id)! + (presentationPriority?.(left) ?? 0)),
    );
  let episodes = 0;
  for (const entry of associated) {
    if ((presentationPriority?.(entry) ?? 0) < -0.115 && !matchesMemoryEntry(entry, matches)) continue;
    if (entry.episode) {
      if (
        episodes >= 2 ||
        entry.sources.some((source) =>
          [...candidates.values()].some((selected) =>
            selected.sources.some(
              (other) => other.conversationId === source.conversationId && other.messageId === source.messageId,
            ),
          ),
        )
      )
        continue;
      episodes++;
    }
    include(entry);
  }
  return [...candidates.values()].slice(0, personal ? 5 : 4).map((entry) => ({
    ...entry,
    sources: entry.sources.filter((source) => source.conversationId !== conversationId).slice(0, 2),
    ...(entry.packages ? { packages: entry.packages.slice(0, 2) } : {}),
    ...(entry.manual ? { manual: entry.manual.slice(0, 2) } : {}),
  }));
}

/** A recipient's distinct scopes must agree before either one enters that conversation. */
export function compatibleProjectMemory(personal: MemoryEntry[], team: MemoryEntry[]) {
  if (!team.length) return personal;
  const own = new Map(personal.map((entry) => [entry.id, entry]));
  const conflicts = new Set<string>();
  for (const item of team) {
    const id = entryId(item.key, item.scope);
    const privateEntry = own.get(id);
    if (
      privateEntry &&
      (privateEntry.state !== "active" || item.state !== "active" || privateEntry.value !== item.value)
    )
      conflicts.add(id);
  }
  return [...personal, ...team].map((entry): MemoryEntry =>
    conflicts.has(entryId(entry.key, entry.scope))
      ? { ...entry, state: "conflict", value: null, version: null, sources: [] }
      : entry,
  );
}
