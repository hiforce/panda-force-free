import type { KnowledgeEvidenceSource } from "../../../shared/knowledge/contracts.js";
import { KnowledgeTaskError } from "./contracts.js";

/** Escaping is included in the native tool-frame budget; offsets always refer to the original UTF-16 text. */
export function knowledgeTextChunk(source: KnowledgeEvidenceSource, start: number) {
  if (!Number.isSafeInteger(start) || start < 0 || start > source.text.length)
    throw new KnowledgeTaskError("invalidInput");
  const first = source.text.codePointAt(start);
  const minimumEnd = start + (first === undefined ? 0 : first > 0xffff ? 2 : 1);
  let end = Math.min(source.text.length, start + 8000);
  while (end >= minimumEnd) {
    if ((source.text.codePointAt(end - 1) ?? 0) > 0xffff) end--;
    const chunk = {
      id: source.id,
      version: source.version,
      kind: source.kind,
      start,
      text: source.text.slice(start, end),
      next: end < source.text.length ? end : null,
      sections: source.sections.filter((section) => section.start < end && section.end > start).slice(0, 32),
    };
    if (JSON.stringify(chunk).length <= 30000) return chunk;
    if (end === minimumEnd) break;
    end = Math.max(minimumEnd, start + Math.floor((end - start) / 2));
  }
  throw new KnowledgeTaskError("contextLimit");
}
