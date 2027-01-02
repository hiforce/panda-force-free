import { groupMemoryTopics } from "../../ai-core/index.js";
import type { MemoryEntry, MemoryTopicPage } from "../../shared/project-memory/contracts.js";
import { digest } from "./records.js";

// Project only currently authorized facts. Path hashes are navigation keys, never grants.
export function memoryTopicPage(catalog: readonly MemoryEntry[], topic = "", query = "", offset = 0): MemoryTopicPage {
  return groupMemoryTopics(
    catalog.filter((e) => e.state === "active" && !e.episode && !e.team && e.value),
    (key) => digest(["topic-path", key]),
    topic,
    query,
    offset,
  );
}
