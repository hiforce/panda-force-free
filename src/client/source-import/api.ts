import { createJsonRequester, requestJson } from "../core/http-json.js";
import type { SourceStagePurpose, SourceStageView } from "../../shared/packages/stages/contracts.js";
import type { SourceLimits } from "../../shared/packages/sources/contracts.js";
import type { SourceSnapshotDescriptor } from "../../shared/packages/sources/snapshot.js";
import type { TemplateSourceInspection } from "../../shared/templates/sources/contracts.js";

export class SourceApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super("Source request failed");
  }
}
const sourceError = (status: number, payload: unknown) => new SourceApiError(status, payload);
const requestSource = createJsonRequester({ base: "/api/package-sources", error: sourceError });

export function inspectTemplateSource(id: string, signal?: AbortSignal) {
  return requestJson<TemplateSourceInspection>("/api/templates/source-discovery", {
    query: new URLSearchParams({ id }),
    signal,
    timeoutMs: 15_000,
    error: sourceError,
  });
}
export function sourceImportApi(purpose: SourceStagePurpose) {
  const identity = (id: string) => new URLSearchParams({ purpose, id });
  return {
    policy: (signal?: AbortSignal) => requestSource<{ limits: SourceLimits }>("/policy", { signal, timeoutMs: 15_000 }),
    list: (signal?: AbortSignal) =>
      requestSource<SourceStageView[]>("?" + new URLSearchParams({ purpose }), { signal }),
    submit: (operationId: string, input: unknown) =>
      requestSource<SourceStageView>("", { method: "POST", body: { purpose, operationId, request: input } }),
    task: (id: string) => requestSource<SourceStageView>("/task?" + identity(id), { timeoutMs: 15_000 }),
    inspect: (id: string) => requestSource<SourceSnapshotDescriptor>("/inspect?" + identity(id)),
    upload: (task: SourceStageView, file: File) =>
      requestSource<SourceStageView>(
        "/upload?" +
          new URLSearchParams({
            purpose,
            id: task.id,
            revision: String(task.revision),
          }),
        { method: "POST", headers: { "content-type": "application/zip" }, rawBody: file },
      ),
    cancel: (task: SourceStageView) =>
      requestSource<SourceStageView>("/cancel", {
        method: "POST",
        body: { purpose, id: task.id, revision: task.revision },
      }),
    remove: (task: SourceStageView) =>
      requestSource<SourceStageView>("/remove", {
        method: "POST",
        body: { purpose, id: task.id, revision: task.revision },
      }),
  };
}
export async function sourceFileDigest(file: File): Promise<string> {
  const value = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
