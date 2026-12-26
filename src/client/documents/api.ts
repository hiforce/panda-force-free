import { request } from "../core/http-client.js";
import { readJsonResponse, requestJson } from "../core/http-json.js";
import { personalContentPath } from "../../shared/creative/scope.js";
import type {
  DocumentDetail,
  DocumentPage,
  DocumentRevision,
  DocumentSpace,
  DocumentSpaceInput,
  ImportResult,
  SourceInspection,
} from "../../shared/documents/contracts.js";

export class DocumentApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super("Document request failed");
  }
}
function json<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson(personalContentPath(path, body), {
    method,
    signal,
    body,
    error: (status, payload) => new DocumentApiError(status, payload),
  });
}
export { json as documentJson };
export const documentApi = {
  sourceProfile: (id: string) =>
    json<{ space: DocumentSpace; profile: import("../../shared/sites/profile.js").SiteSourceProfile | null }>(
      "/api/document-spaces/source-profile?" + new URLSearchParams({ id }),
    ),
  sourceOptions: (id: string) =>
    json<import("../../shared/sites/profile.js").SourceConfigurationOptions>(
      "/api/document-spaces/source-profile/options?" + new URLSearchParams({ id }),
    ),
  inspectSourceProfile: (id: string, locale: string, files: string[], webp: boolean) =>
    json<import("../../shared/sites/profile.js").SourceConfigurationProposal>(
      "/api/document-spaces/source-profile/inspect",
      "POST",
      { id, locale, files, webp },
    ),
  saveSourceProfile: (id: string, version: number, profile: unknown) =>
    json<{ space: DocumentSpace }>("/api/document-spaces/source-profile?" + new URLSearchParams({ id }), "PUT", {
      version,
      profile,
    }),
  themes: (engine = "markdown") =>
    json<{ themes: import("../../shared/presentation/themes.js").SiteThemeDescriptor[] }>(
      "/api/document-themes?" + new URLSearchParams({ engine }),
    ),
  setTheme: (id: string, version: number, theme: string) =>
    json<{ space: DocumentSpace }>("/api/document-spaces/theme", "PUT", { id, version, theme }),
  spaces: (project: string, signal?: AbortSignal) =>
    json<{ spaces: DocumentSpace[] }>(
      "/api/document-spaces?" + new URLSearchParams({ project }),
      "GET",
      undefined,
      signal,
    ),
  createSpace: (input: DocumentSpaceInput) => json<{ space: DocumentSpace }>("/api/document-spaces", "POST", input),
  inspect: (path: string) => json<SourceInspection>("/api/document-spaces/inspect", "POST", { path }),
  importImages: (id: string, revision: number) =>
    json<import("../../shared/documents/contracts.js").DocumentAssetImportResult>(
      "/api/documents/import-assets",
      "POST",
      { id, revision },
    ),
  scan: (spaceId: string) => json<ImportResult>("/api/document-spaces/import", "POST", { spaceId }),
  list: (space: string, search = "", offset = 0, signal?: AbortSignal) =>
    json<DocumentPage>(
      "/api/documents?" + new URLSearchParams({ space, search, offset: String(offset) }),
      "GET",
      undefined,
      signal,
    ),
  detail: (id: string) => json<DocumentDetail>("/api/documents/detail?" + new URLSearchParams({ id })),
  create: (input: { spaceId: string; path: string; title: string; locale: string; content: string }) =>
    json<DocumentDetail>("/api/documents", "POST", input),
  save: (
    id: string,
    input: {
      revision: number;
      title: string;
      locale: string;
      content: string;
      body?: import("../../shared/documents/rich-body.js").RichDocumentBody;
      restoreRevisionId?: string;
    },
  ) => json<DocumentDetail>("/api/documents/detail?" + new URLSearchParams({ id }), "PUT", input),
  history: (id: string) =>
    json<{ revisions: Omit<DocumentRevision, "content">[] }>("/api/documents/revisions?" + new URLSearchParams({ id })),
  revision: (id: string, revision: string) =>
    json<{ revision: DocumentRevision }>("/api/documents/revisions?" + new URLSearchParams({ id, revision })),
};

export const documentResourcesApi = {
  assets: (document: string) =>
    json<{ assets: import("../../shared/documents/contracts.js").DocumentAsset[] }>(
      "/api/document-assets?" + new URLSearchParams({ document }),
    ),
  async upload(document: string, file: File) {
    const response = await request("/api/document-assets?" + new URLSearchParams({ document, name: file.name }), {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    return readJsonResponse<{ asset: import("../../shared/documents/contracts.js").DocumentAsset }>(
      response,
      (status, payload) => new DocumentApiError(status, payload),
    );
  },
  languages: (id: string) =>
    json<{ documents: import("../../shared/documents/contracts.js").DocumentRecord[] }>(
      "/api/document-languages?" + new URLSearchParams({ id }),
    ),
  link: (id: string, otherId: string) =>
    json<{ documents: import("../../shared/documents/contracts.js").DocumentRecord[] }>(
      "/api/document-languages?" + new URLSearchParams({ id }),
      "POST",
      { otherId },
    ),
  unlink: (id: string) =>
    json<{ documents: import("../../shared/documents/contracts.js").DocumentRecord[] }>(
      "/api/document-languages?" + new URLSearchParams({ id }),
      "DELETE",
    ),
};
