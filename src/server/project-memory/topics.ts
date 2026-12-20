import type { MemoryEntry, MemoryTopicPage } from "../../shared/project-memory/contracts.js";
import { digest } from "./records.js";

const pageSize = 16;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const byTime = (a: MemoryEntry, b: MemoryEntry) =>
  (b.recordedAt ?? 0) - (a.recordedAt ?? 0) || a.id.localeCompare(b.id);

// Project only currently authorized facts. Path hashes are navigation keys, never grants.
export function memoryTopicPage(catalog: readonly MemoryEntry[], topic = "", query = "", offset = 0): MemoryTopicPage {
  const keys = new Map<string, string>();
  const pathId = (parts: string[]) => {
    const key = JSON.stringify(parts.map(normalize));
    if (!keys.has(key)) keys.set(key, digest(["topic-path", key]));
    return keys.get(key)!;
  };
  const path: MemoryTopicPage["path"] = [];
  const rows = catalog
    .filter((e) => e.state === "active" && !e.episode && !e.team && e.value)
    .map((entry) => {
      const names = (entry.annotations?.path ?? [])
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      if (!names.length) names.push("");
      if (topic && !path.length) {
        for (let i = 1; i <= names.length; i++) {
          if (pathId(names.slice(0, i)) !== topic) continue;
          for (let j = 0; j < i; j++) path.push({ name: names[j]!, id: pathId(names.slice(0, j + 1)) });
          break;
        }
      }
      return { entry, names };
    });
  const depth = path.length;
  const term = normalize(query);
  const scope = rows.filter(({ names }) => !topic || (depth > 0 && pathId(names.slice(0, depth)) === topic));
  const groups = new Map<string, MemoryTopicPage["topics"][number]>();
  const facts: MemoryEntry[] = [];
  const singletons = new Map<string, MemoryEntry>();
  for (const { entry, names } of scope.sort((a, b) => byTime(a.entry, b.entry))) {
    if (term) {
      if (
        [
          entry.title,
          entry.value,
          entry.key,
          ...names,
          ...(entry.annotations?.aliases ?? []),
          ...(entry.annotations?.keywords ?? []),
        ].some((x) => x && normalize(x).includes(term))
      )
        facts.push(entry);
    } else if (depth >= names.length || (depth > 0 && scope.length <= pageSize)) facts.push(entry);
    else {
      const id = pathId(names.slice(0, depth + 1));
      const group = groups.get(id);
      if (group) {
        group.count++;
        singletons.delete(id);
      } else {
        if (depth) singletons.set(id, entry);
        groups.set(id, {
          id,
          name: names[depth]!,
          count: 1,
          recent: Array.from(entry.title || entry.value || "")
            .slice(0, 90)
            .join(""),
          updatedAt: entry.recordedAt,
        });
      }
    }
  }
  // A single leaf should not require an extra round trip.
  for (const [id, entry] of singletons) {
    groups.delete(id);
    facts.push(entry);
  }
  if (singletons.size) facts.sort(byTime);
  const topics = [...groups.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const size = topics.length + facts.length;
  const start = Math.min(offset, Math.max(0, Math.floor((size - 1) / pageSize) * pageSize));
  return {
    path,
    total: term ? facts.length : scope.length,
    offset: start,
    previous: start ? Math.max(0, start - pageSize) : null,
    next: start + pageSize < size ? start + pageSize : null,
    topics: topics.slice(start, start + pageSize),
    entries: facts.slice(Math.max(0, start - topics.length), Math.max(0, start + pageSize - topics.length)),
  };
}
