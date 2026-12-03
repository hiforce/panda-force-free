import type { MySQLEditorialSession } from "./mysql-session.js";
import type {
  EditorialApplicationIntent,
  EditorialProposal,
  EditorialReceipt,
} from "../../shared/editorial/contracts.js";
import { EditorialError } from "./errors.js";
import { MySQLEditorialHistoryRepository } from "./history/mysql-repository.js";
import type { AsyncEditorialProposalStore } from "./async-ports.js";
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
export class MySQLEditorialRepository implements AsyncEditorialProposalStore {
  private history: MySQLEditorialHistoryRepository;
  constructor(private db: MySQLEditorialSession) {
    this.history = new MySQLEditorialHistoryRepository(db);
  }
  transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }
  proposalTransaction<T>(id: string, work: () => T | Promise<T>): Promise<T> {
    return this.db.proposalTransaction(id, work);
  }
  async existing(owner: string, id: string, request: string) {
    const row = await this.db.one<{
      owner: string;
      request: string;
    }>("SELECT owner,request FROM panda_force_editorial_proposals WHERE id=?", [id]);
    if (!row) return null;
    if (row.owner !== owner) throw new EditorialError("notFound", 404);
    if (row.request !== request) throw new EditorialError("invalidInput", 409);
    return await this.get(owner, id);
  }
  async create(owner: string, request: string, proposal: EditorialProposal) {
    return await this.transaction(async () => {
      const existing = await this.existing(owner, proposal.id, request);
      if (existing) return existing;
      const payload = JSON.stringify(proposal);
      await this.db.run(
        "INSERT INTO panda_force_editorial_proposals(id,documentId,owner,request,payload,digest,createdAt,sourceProjectId) VALUES(?,?,?,?,?,?,?,?)",
        [
          proposal.id,
          proposal.source.documentId,
          owner,
          request,
          payload,
          editorialPayloadDigest(payload),
          proposal.createdAt,
          proposal.source.projectId ?? null,
        ],
      );
      await this.history.insert(owner, proposal);
      return await this.get(owner, proposal.id);
    });
  }
  async historyPage(owner: string, documentId: string, before: string | null, projectId?: string) {
    return await this.history.page(owner, documentId, before, projectId);
  }
  async get(owner: string, id: string) {
    return this.db.snapshot(async () => {
      const row = await this.db.one<EditorialProposalRow>(
        "SELECT payload,digest,documentId,sourceProjectId FROM panda_force_editorial_proposals WHERE id=? AND owner=?",
        [id, owner],
      );
      assertEditorialProposal(row);
      const application = await this.db.one<EditorialReceiptRow>(
        "SELECT payload,digest,selection FROM panda_force_editorial_applications WHERE proposalId=?",
        [id],
      );
      return readEditorialProposal(row, application, owner, id);
    });
  }
  async apply(receipt: EditorialReceipt, selection: string) {
    const payload = JSON.stringify(receipt);
    await this.db.run(
      "INSERT INTO panda_force_editorial_applications(proposalId,selection,payload,digest) VALUES(?,?,?,?)",
      [receipt.proposalId, selection, payload, editorialPayloadDigest(payload)],
    );
  }
  async list(owner: string, documentId: string, projectId?: string) {
    return (
      await this.db.all<{
        id: string;
      }>(
        "SELECT id FROM panda_force_editorial_proposals WHERE owner=? AND documentId=? AND sourceProjectId <=> ? ORDER BY createdAt DESC,sequence DESC LIMIT 50",
        [owner, documentId, projectId ?? null],
      )
    ).map((row) => row.id);
  }
  async intent(owner: string, id: string): Promise<EditorialApplicationIntent | null> {
    return this.db.snapshot(async () => {
      const stored = await this.get(owner, id),
        row = await this.db.one<EditorialStoredPayload>(
          "SELECT payload,digest FROM panda_force_editorial_application_intents WHERE proposalId=?",
          [id],
        );
      return readEditorialIntent(row, stored, owner, id);
    });
  }
  async reserve(intent: EditorialApplicationIntent): Promise<EditorialApplicationIntent> {
    return await this.proposalTransaction(intent.proposalId, async () => {
      const previous = await this.intent(intent.reviewer, intent.proposalId);
      if (previous) {
        assertEditorialIntentReplay(previous, intent);
        return previous;
      }
      const payload = JSON.stringify(intent);
      await this.db.run(
        "INSERT INTO panda_force_editorial_application_intents(proposalId,payload,digest) VALUES(?,?,?)",
        [intent.proposalId, payload, editorialPayloadDigest(payload)],
      );
      return (await this.intent(intent.reviewer, intent.proposalId))!;
    });
  }
}
