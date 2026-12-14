import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import { memoryPriority } from "./priority.js";
import { memoryCredentialPattern } from "./rules.js";

// Render a view from live, authorized entries. Never leave withdrawn facts in a workspace file.
export function coreEntries(entries: readonly MemoryEntry[], now: number) {
  const score = (e: MemoryEntry) =>
    (e.annotations?.core ? 100 : 0) + (e.annotations?.importance ?? 0) + memoryPriority(e, now) * 30;
  const topics = new Set<string>();
  const selected: MemoryEntry[] = [];
  let bytes = 0;
  for (const e of entries
    .filter(
      (e) =>
        e.scope === "project" &&
        !e.team &&
        !e.episode &&
        e.state === "active" &&
        e.value &&
        e.version &&
        e.annotations?.path.length &&
        (e.annotations.core || e.annotations.importance >= 95) &&
        !memoryCredentialPattern.test(e.value),
    )
    .sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))) {
    const topic = e.annotations!.path.slice(0, 2).join(" / ");
    const size = Buffer.byteLength(topic + e.value) + 64;
    if (topics.has(topic) || bytes + size > 2300) continue;
    topics.add(topic);
    selected.push(e);
    bytes += size;
    if (selected.length === 6) break;
  }
  return selected;
}

// Follow model-provided topic paths and shared entity names, bounded to one hop.
export function topicRanks(entries: readonly MemoryEntry[], ranks: Map<string, number>) {
  const seeds = entries
    .filter((e) => e.state === "active" && !e.episode && !e.team && (ranks.get(e.id) ?? 0) > 0.26)
    .sort((a, b) => ranks.get(b.id)! - ranks.get(a.id)!)
    .slice(0, 3);
  const links = (e: MemoryEntry) =>
    [...(e.annotations?.keywords ?? []), ...(e.annotations?.aliases ?? [])].map((x) => x.toLowerCase());
  for (const seed of seeds) {
    const labels = new Set(links(seed));
    const path = seed.annotations?.path;
    for (const entry of entries) {
      if (entry.team || entry.episode || entry.state !== "active" || entry === seed || entry.scope !== seed.scope)
        continue;
      const match =
        path && path.length >= 2 && path.slice(0, 2).every((part, i) => part === entry.annotations?.path[i]);
      const shared = links(entry).filter((x) => labels.has(x)).length;
      if (!match && shared < 2) continue;
      const score = ranks.get(seed.id)! * (match ? 0.65 : 0.5);
      ranks.set(entry.id, Math.max(score, ranks.get(entry.id) ?? 0));
    }
  }
}
