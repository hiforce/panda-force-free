import type { MetadataStore } from "../../shared/async-value.js";
import type { EditorialApplicationIntent, EditorialReceipt } from "../../shared/editorial/contracts.js";
import type { RichDocumentBody } from "../../shared/documents/rich-body.js";
import type { StorageMode, StorageResult, StorageSession, StorageValue } from "../../shared/storage/session.js";
import type { AppliedEditorialSource, EditorialProposalRecords, EditorialSources } from "./ports.js";

export type EditorialSourceGuard = () => StorageValue<void>;

export interface EditorialSourceCompletion<M extends StorageMode> {
  receipt(): StorageResult<M, EditorialReceipt | null>;
  record(applied: AppliedEditorialSource): StorageResult<M, EditorialReceipt>;
}

export interface EditorialWorkflowSources<M extends StorageMode> extends Omit<EditorialSources, "authorize" | "apply"> {
  authorize(documentId: string, projectId?: string): StorageValue<EditorialSourceGuard>;
  apply(
    intent: EditorialApplicationIntent,
    body: RichDocumentBody,
    completion: EditorialSourceCompletion<M>,
  ): StorageValue<EditorialReceipt>;
}

export interface EditorialWorkflowStore<M extends StorageMode> {
  records: MetadataStore<EditorialProposalRecords>;
  metadata: StorageSession<M>;
  proposal(id: string): Pick<StorageSession<M>, "transaction">;
}
