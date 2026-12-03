import type { DocumentRecord, SourceDocument } from "../../shared/documents/contracts.js";

type ImportWrite = { kind: "create" } | { kind: "rename" | "replace"; document: DocumentRecord };

/** Classify source changes under the adapter's transaction without mutating persisted records. */
export function createDocumentSourceImport(sources: readonly SourceDocument[], imported: readonly DocumentRecord[]) {
  const paths = new Set(sources.map((source) => source.path));
  const occurrences = new Map<string, number>();
  for (const { hash } of sources) occurrences.set(hash, (occurrences.get(hash) ?? 0) + 1);
  const renameFrom = new Map<string, DocumentRecord | null>();
  for (const document of imported) {
    const hash = document.importedHash;
    if (hash === null || occurrences.get(hash) !== 1 || paths.has(document.path)) continue;
    renameFrom.set(hash, renameFrom.has(hash) ? null : document);
  }

  const result = { created: 0, updated: 0, unchanged: 0, conflicts: [] as string[] };
  function classify(source: SourceDocument, current: DocumentRecord | null): ImportWrite | undefined {
    if (!current) {
      const match = renameFrom.get(source.hash);
      if (match) {
        result.unchanged++;
        return { kind: "rename", document: match };
      }
      result.created++;
      return { kind: "create" };
    }
    if (current.importedHash === source.hash) {
      result.unchanged++;
      return;
    }
    if (!current.importedHash || current.revision !== current.importedRevision) {
      result.conflicts.push(source.path);
      return;
    }
    result.updated++;
    return { kind: "replace", document: current };
  }
  return { classify, result };
}
