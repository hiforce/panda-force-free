import { requestJson } from "../core/http-json.js";
import type { WorkflowRecord, WorkflowRecoveryEvidence } from "../../shared/delivery/workflow.js";
export class SocialApiError extends Error {
  constructor(readonly payload: unknown) {
    super("Social publication request failed");
  }
}
function json<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson("/api/social-publications" + path, {
    method,
    body,
    signal,
    error: (_, payload) => new SocialApiError(payload),
  });
}
const recoveryBinding = (record: WorkflowRecord) => ({
  id: record.plan.id,
  kind: record.plan.kind,
  fingerprint: record.plan.fingerprint,
});
export const socialApi = {
  detail: (kind: string, id: string, signal?: AbortSignal) =>
    json<{ publication: WorkflowRecord }>("/detail?" + new URLSearchParams({ kind, id }), "GET", undefined, signal),
  successor: (record: WorkflowRecord, successorId: string) =>
    json<{ publication: WorkflowRecord }>("/successor", "POST", {
      ...recoveryBinding(record),
      stateToken: record.continuationToken,
      successorId,
      acceptContinuation: true,
    }),
  inspect: (record: WorkflowRecord, stepId: number, remoteId: string) =>
    json<{ evidence: WorkflowRecoveryEvidence }>("/recovery/inspect", "POST", {
      ...recoveryBinding(record),
      stepId,
      remoteId,
      acceptLookupCosts: true,
    }),
  adopt: (record: WorkflowRecord, evidenceId: string) =>
    json<{ publication: WorkflowRecord }>("/recovery/adopt", "POST", {
      ...recoveryBinding(record),
      evidenceId,
      acceptExistingResult: true,
    }),
  context: (variant: string, signal?: AbortSignal) =>
    json<{ projectId: string; spaceId: string; sourceProjectId?: string }>(
      "/context?" + new URLSearchParams({ variant }),
      "GET",
      undefined,
      signal,
    ),
  list: (space: string, project?: string, signal?: AbortSignal) =>
    json<{ publications: WorkflowRecord[] }>(
      "?" + new URLSearchParams({ space, ...(project === undefined ? {} : { project }) }),
      "GET",
      undefined,
      signal,
    ),
  prepare: (input: { id: string; variantId: string; connectionId: string }) =>
    json<{ publication: WorkflowRecord }>("", "POST", input),
  article: (input: { id: string; draftId: string }) =>
    json<{ publication: WorkflowRecord }>("/article-publish", "POST", input),
  submit: (record: WorkflowRecord, resume: boolean) =>
    json<{ publication: WorkflowRecord }>("/submit", "POST", {
      id: record.plan.id,
      kind: record.plan.kind,
      fingerprint: record.plan.fingerprint,
      acceptPlatformCosts: true,
      acceptPlatformEligibility: true,
      resume,
    }),
  cancel: (record: WorkflowRecord) =>
    json<{ publication: WorkflowRecord }>("/cancel", "POST", { id: record.plan.id, kind: record.plan.kind }),
};
