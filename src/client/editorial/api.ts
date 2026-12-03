import { requestJson } from "../core/http-json.js";
import type { EditorialDetail, EditorialReceipt, EditorialHistoryPage } from "../../shared/editorial/contracts.js";
import type { EditorialJob, EditorialProcessingProfile } from "../../shared/editorial/jobs.js";

export class EditorialApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super("Editorial request failed");
  }
}
const json = <T>(path: string, method = "GET", body?: unknown) =>
  requestJson<T>(path, { method, body, error: (status, payload) => new EditorialApiError(status, payload) });
export function editorialApiFor(projectId?: string) {
  const query = (fields: Record<string, string>) =>
    new URLSearchParams({ ...fields, ...(projectId === undefined ? {} : { project: projectId }) });
  return {
    history: (document: string, before?: string) =>
      json<EditorialHistoryPage>(
        "/api/document-editorial/history?" + query({ document, ...(before ? { before } : {}) }),
      ),
    detail: (id: string) => json<EditorialDetail>("/api/document-editorial/detail?" + query({ id })),
    prepare: (id: string, documentId: string, revisionId: string) =>
      json<EditorialDetail>("/api/document-editorial", "POST", {
        id,
        documentId,
        revisionId,
        mode: "spacing",
        ...(projectId === undefined ? {} : { projectId }),
      }),
    accept: (id: string, digest: string, selected: string[]) =>
      json<{ receipt: EditorialReceipt }>("/api/document-editorial/accept", "POST", { id, digest, selected }),
    processors: () =>
      json<{ profiles: EditorialProcessingProfile[]; configurationInvalid: boolean; runtimeSelection?: boolean }>(
        "/api/document-editorial/processors",
      ),
    jobs: (document: string) => json<{ jobs: EditorialJob[] }>("/api/document-editorial/jobs?" + query({ document })),
    job: (id: string) => json<{ job: EditorialJob }>("/api/document-editorial/jobs/detail?" + query({ id })),
    submitJob: (input: {
      id: string;
      documentId: string;
      revisionId: string;
      profileId: string;
      runtimeId?: string;
      model?: string;
      effort?: string;
      mode: "proofread" | "rewrite";
    }) =>
      json<{ job: EditorialJob }>("/api/document-editorial/jobs", "POST", {
        ...input,
        ...(projectId === undefined ? {} : { projectId }),
      }),
    cancelJob: (id: string) =>
      json<{ job: EditorialJob }>("/api/document-editorial/jobs/action", "POST", { id, action: "cancel" }),
    retryJob: (id: string, retryId: string) =>
      json<{ job: EditorialJob }>("/api/document-editorial/jobs/action", "POST", { id, action: "retry", retryId }),
  };
}
export const editorialApi = editorialApiFor();
export type EditorialApi = ReturnType<typeof editorialApiFor>;
