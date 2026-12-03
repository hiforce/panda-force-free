import type { SavedSourcePage } from "../../shared/content-sources/catalog.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { documentJson, DocumentApiError } from "../documents/api.js";

interface SourceCatalogQuery {
  project: string;
  kind: string;
  search: string;
  offset: number;
  head?: string;
}

export function readKnowledgeSources(query: SourceCatalogQuery, signal: AbortSignal) {
  const { project, kind, search, offset, head } = query;
  const params = new URLSearchParams({
    project,
    contentKinds: kind,
    search,
    offset: String(offset),
    ...(head ? { head } : {}),
  });
  return documentJson<SavedSourcePage>(
    "/api/content-sources?" + params,
    "GET",
    undefined,
    AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  );
}

export function sourceCatalogFailure(error: unknown): MessageId {
  return error instanceof DocumentApiError && error.status === 409
    ? "knowledge.rulesSourcesChanged"
    : "knowledge.sourceUnavailable";
}

export function sourceCatalogRange(page: SavedSourcePage, offset: number) {
  return { start: page.total ? offset + 1 : 0, end: offset + page.sources.length, total: page.total };
}
