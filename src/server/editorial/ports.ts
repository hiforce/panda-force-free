import type { RichDocumentBody } from "../../shared/documents/rich-body.js";
import type {
  EditorialApplicationIntent,
  EditorialProposal,
  EditorialReceipt,
  EditorialSourceRef,
  EditorialSummary,
} from "../../shared/editorial/contracts.js";

export interface EditorialSource {
  ref: EditorialSourceRef;
  body: RichDocumentBody;
}
export interface EditorialSources {
  authorize(documentId: string, projectId?: string): (() => void) | Promise<() => void>;
  current(documentId: string, projectId?: string): EditorialSourceRef | Promise<EditorialSourceRef>;
  revision(documentId: string, revisionId: string, projectId?: string): EditorialSource | Promise<EditorialSource>;
  apply(
    intent: EditorialApplicationIntent,
    body: RichDocumentBody,
    completion: EditorialCompletion,
  ): EditorialReceipt | Promise<EditorialReceipt>;
  applied(
    intent: EditorialApplicationIntent,
    body: RichDocumentBody,
  ): AppliedEditorialSource | null | Promise<AppliedEditorialSource | null>;
}
export interface AppliedEditorialSource {
  ref: EditorialSourceRef;
  commit?: string;
}
/** The source adapter chooses its native commit boundary; completion never contains asynchronous IO. */
export interface EditorialCompletion {
  receipt(): EditorialReceipt | null;
  record(applied: AppliedEditorialSource): EditorialReceipt;
}
export interface EditorialProcessor {
  prepare(source: EditorialSource): Pick<EditorialProposal, "producer" | "edits" | "truncated">;
}

export interface StoredEditorialProposal {
  proposal: EditorialProposal;
  digest: string;
  receipt: EditorialReceipt | null;
  selection: string | null;
}

export interface EditorialProposalRecords {
  existing(owner: string, id: string, request: string): StoredEditorialProposal | null;
  create(owner: string, request: string, proposal: EditorialProposal): StoredEditorialProposal;
  historyPage(
    owner: string,
    documentId: string,
    before: string | null,
    projectId?: string,
  ): {
    reviews: Omit<EditorialSummary, "stale">[];
    nextCursor: string | null;
  };
  get(owner: string, id: string): StoredEditorialProposal;
  apply(receipt: EditorialReceipt, selection: string): void;
  list(owner: string, documentId: string, projectId?: string): string[];
  intent(owner: string, id: string): EditorialApplicationIntent | null;
  reserve(intent: EditorialApplicationIntent): EditorialApplicationIntent;
}

export interface EditorialProposalStore extends EditorialProposalRecords {
  transaction<T>(work: () => T): T;
}
