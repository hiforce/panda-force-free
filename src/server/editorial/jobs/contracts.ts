import type { EditorialJob, EditorialJobState, EditorialJobFailure } from "../../../shared/editorial/jobs.js";
import type { AsyncStore } from "../../../shared/async-store.js";
import type { EditorialSource } from "../ports.js";
import type { EditorialModelProfile, ModelEditorialMode } from "../model/contracts.js";

export interface EditorialJobSpec {
  schema: 1;
  id: string;
  proposalId: string;
  source: Pick<EditorialSource, "ref">;
  mode: ModelEditorialMode;
  profile: EditorialModelProfile;
}
export interface EditorialJobRow {
  id: string;
  owner: string;
  documentId: string;
  request: string;
  payload: string;
  digest: string;
  state: EditorialJobState;
  attempts: number;
  generation: number;
  budget: number;
  leaseToken: string | null;
  leaseUntil: number | null;
  proposalId: string | null;
  failure: EditorialJobFailure | null;
  createdAt: number;
  updatedAt: number;
  sourceProjectId: string | null;
}
export interface EditorialJobRecord {
  row: EditorialJobRow;
  spec: EditorialJobSpec;
  job: EditorialJob;
}
export interface EditorialClaim extends EditorialJobRecord {
  token: string;
}
export class EditorialLeaseLost extends Error {}

export interface EditorialJobLeases {
  claim(now: number, leaseMs: number): EditorialClaim | null;
  heartbeat(claim: EditorialClaim, now: number, leaseMs: number): boolean;
  release(claim: EditorialClaim, now: number): boolean;
  fail(claim: EditorialClaim, now: number, failure: EditorialJobFailure): boolean;
}

export interface EditorialJobRecords extends EditorialJobLeases {
  get(owner: string, id: string): EditorialJobRecord;
  existing(owner: string, id: string, request: string): EditorialJobRecord | null;
  create(owner: string, request: string, spec: EditorialJobSpec, now: number): EditorialJobRecord;
  list(owner: string, documentId: string, projectId?: string): EditorialJob[];
  complete(claim: EditorialClaim, now: number, proposal: () => string): EditorialJob;
  cancel(owner: string, id: string, now: number): EditorialJob;
  retried(owner: string, id: string, retryId: string): boolean;
  retry(owner: string, id: string, retryId: string, now: number): EditorialJob;
}

export interface EditorialJobStore extends EditorialJobRecords {
  transaction<T>(work: () => T): T;
}

export interface AsyncEditorialJobStore extends AsyncStore<EditorialJobRecords> {
  transaction<T>(work: () => T | Promise<T>): Promise<T>;
}
