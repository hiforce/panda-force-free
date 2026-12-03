import type { Database } from "bun:sqlite";
import type {
  EditorialApplicationIntent,
  EditorialProposal,
  EditorialReceipt,
} from "../../shared/editorial/contracts.js";
import { EditorialError } from "./errors.js";
import { migrateEditorial } from "./schema.js";
import { EditorialHistoryRepository } from "./history/repository.js";
import type { EditorialProposalStore } from "./ports.js";

import {
  assertEditorialIntentReplay,
  assertEditorialProposal,
  editorialPayloadDigest,
  readEditorialIntent,
  readEditorialProposal,
  type EditorialProposalRow,
  type EditorialReceiptRow,
  type EditorialStoredPayload,
} from "./proposal-records.js";

/** Immutable proposals and application intents do not pretend that native source storage shares their transaction. */
export class EditorialRepository implements EditorialProposalStore {
  private history: EditorialHistoryRepository;
  constructor(private db: Database) {
    migrateEditorial(db);
    this.history = new EditorialHistoryRepository(db);
  }
  transaction<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }
  existing(owner: string, id: string, request: string) {
    const row = this.db
      .query<{ owner: string; request: string }, [string]>("SELECT owner,request FROM editorial_proposals WHERE id=?")
      .get(id);
    if (!row) return null;
    if (row.owner !== owner) throw new EditorialError("notFound", 404);
    if (row.request !== request) throw new EditorialError("invalidInput", 409);
    return this.get(owner, id);
  }
  create(owner: string, request: string, proposal: EditorialProposal) {
    return this.transaction(() => {
      const existing = this.existing(owner, proposal.id, request);
      if (existing) return existing;
      const payload = JSON.stringify(proposal);
      this.db
        .query(
          "INSERT INTO editorial_proposals(id,documentId,owner,request,payload,digest,createdAt,sourceProjectId) VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(
          proposal.id,
          proposal.source.documentId,
          owner,
          request,
          payload,
          editorialPayloadDigest(payload),
          proposal.createdAt,
          proposal.source.projectId ?? null,
        );
      this.history.insert(owner, proposal);
      return this.get(owner, proposal.id);
    });
  }
  historyPage(owner: string, documentId: string, before: string | null, projectId?: string) {
    return this.history.page(owner, documentId, before, projectId);
  }
  get(owner: string, id: string) {
    const row = this.db
      .query<EditorialProposalRow, [string, string]>(
        "SELECT payload,digest,documentId,sourceProjectId FROM editorial_proposals WHERE id=? AND owner=?",
      )
      .get(id, owner);
    assertEditorialProposal(row);
    const application = this.db
      .query<EditorialReceiptRow, [string]>(
        "SELECT payload,digest,selection FROM editorial_applications WHERE proposalId=?",
      )
      .get(id);
    return readEditorialProposal(row, application, owner, id);
  }
  apply(receipt: EditorialReceipt, selection: string) {
    const payload = JSON.stringify(receipt);
    this.db
      .query("INSERT INTO editorial_applications(proposalId,selection,payload,digest) VALUES(?,?,?,?)")
      .run(receipt.proposalId, selection, payload, editorialPayloadDigest(payload));
  }
  list(owner: string, documentId: string, projectId?: string) {
    return this.db
      .query<{ id: string }, [string, string, string | null]>(
        "SELECT id FROM editorial_proposals WHERE owner=? AND documentId=? AND sourceProjectId IS ? ORDER BY createdAt DESC,rowid DESC LIMIT 50",
      )
      .all(owner, documentId, projectId ?? null)
      .map((row) => row.id);
  }
  intent(owner: string, id: string): EditorialApplicationIntent | null {
    const stored = this.get(owner, id),
      row = this.db
        .query<EditorialStoredPayload, [string]>(
          "SELECT payload,digest FROM editorial_application_intents WHERE proposalId=?",
        )
        .get(id);
    return readEditorialIntent(row, stored, owner, id);
  }
  reserve(intent: EditorialApplicationIntent): EditorialApplicationIntent {
    return this.transaction(() => {
      const previous = this.intent(intent.reviewer, intent.proposalId);
      if (previous) {
        assertEditorialIntentReplay(previous, intent);
        return previous;
      }
      const payload = JSON.stringify(intent);
      this.db
        .query("INSERT INTO editorial_application_intents(proposalId,payload,digest) VALUES(?,?,?)")
        .run(intent.proposalId, payload, editorialPayloadDigest(payload));
      return this.intent(intent.reviewer, intent.proposalId)!;
    });
  }
}
