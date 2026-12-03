import type { SavedSourcePage } from "../../shared/content-sources/catalog.js";
import type { DocumentPage, DocumentRecord, DocumentSpace } from "../../shared/documents/contracts.js";
import { documentApi, documentJson } from "../documents/api.js";
import { fileDocumentApi } from "../documents/files/api.js";

export type ComposerDocument = Pick<DocumentRecord, "id" | "title" | "path" | "revisionId">;

type DocumentSource = { project: string; storage: "files" } | { space: string; storage: "legacy" };
type DocumentSearch = {
  source: DocumentSource;
  search: string;
  offset: number;
  head?: string;
  signal: AbortSignal;
};

export async function searchComposerDocuments({ source, search, offset, head, signal }: DocumentSearch) {
  const page = { search: search.trim().slice(0, 200), offset: String(offset) };
  if (source.storage === "legacy") {
    const query = new URLSearchParams({ ...page, space: source.space });
    return documentJson<DocumentPage>("/api/documents?" + query, "GET", undefined, signal);
  }
  const query = new URLSearchParams({
    ...page,
    project: source.project,
    contentKinds: "document",
    ...(head ? { head } : {}),
  });
  const result = await documentJson<SavedSourcePage>("/api/content-sources?" + query, "GET", undefined, signal);
  return {
    documents: result.sources.map((row) => ({ ...row, revisionId: row.version })),
    nextOffset: result.nextOffset,
    head: result.head,
  };
}

export async function readComposerDocumentStorage(project: string, signal: AbortSignal) {
  const query = new URLSearchParams({ project });
  const result = await documentJson<{ storage: "files" | "legacy" }>(
    "/api/project-documents/capabilities?" + query,
    "GET",
    undefined,
    signal,
  );
  return result.storage;
}

export async function readComposerDocumentSpaces(project: string, signal: AbortSignal) {
  const query = new URLSearchParams({ project });
  const [published, personal] = await Promise.all([
    documentJson<{ spaces: DocumentSpace[] }>("/api/document-spaces?" + query, "GET", undefined, signal),
    documentJson<{ library: DocumentSpace | null }>("/api/project-documents?" + query, "GET", undefined, signal),
  ]);
  return [...(personal.library ? [personal.library] : []), ...published.spaces];
}

export function composerDocumentAttachment(project: string, files: boolean, record: ComposerDocument) {
  const name =
    (record.title || record.path)
      .replace(/[\p{Cc}\\/:*?"<>|]/gu, "_")
      .slice(0, 160)
      .replace(/\.md$/i, "") + ".md";
  async function load() {
    try {
      const { revision } = await (files
        ? fileDocumentApi(project, record.id).revision(record.revisionId)
        : documentApi.revision(record.id, record.revisionId));
      if (revision.documentId !== record.id || revision.id !== record.revisionId) throw new Error();
      return new File([revision.content], name, { type: "text/markdown" });
    } catch {
      throw new Error("composer.documentUnavailable");
    }
  }
  return { name, load };
}
