import type { Database } from "bun:sqlite";
import type { EditorialProposal } from "../../../shared/editorial/contracts.js";
import {
  editorialHistoryPageSize,
  encodeEditorialHistory,
  projectEditorialHistoryPage,
  readEditorialHistoryCursor,
  type EditorialHistoryRow,
} from "./projection.js";

/** A small independent projection keeps pagination off the immutable proposal and receipt blobs. */
export class EditorialHistoryRepository {
  constructor(private db: Database) {}
  insert(owner: string, proposal: EditorialProposal) {
    const { payload, digest } = encodeEditorialHistory(proposal);
    this.db
      .query(
        `INSERT INTO editorial_history(id,owner,documentId,payload,digest,createdAt,sequence)
      SELECT id,owner,documentId,?,?,createdAt,rowid FROM editorial_proposals WHERE id=? AND owner=?`,
      )
      .run(payload, digest, proposal.id, owner);
    // Schema3 backfills run before the scope column exists; only new explicitly scoped reviews need this projection.
    if (proposal.source.projectId !== undefined)
      this.db
        .query("UPDATE editorial_history SET sourceProjectId=? WHERE id=?")
        .run(proposal.source.projectId, proposal.id);
  }
  page(owner: string, documentId: string, before: string | null, projectId?: string) {
    const [at, sequence] = readEditorialHistoryCursor(before),
      rows = this.db
        .query<EditorialHistoryRow, [string, string, string | null, number, number, number]>(
          `SELECT h.id,h.payload,h.digest,h.createdAt,h.sequence,EXISTS(SELECT 1 FROM editorial_applications a WHERE a.proposalId=h.id) AS applied
      FROM editorial_history h WHERE h.owner=? AND h.documentId=? AND h.sourceProjectId IS ? AND (h.createdAt<? OR (h.createdAt=? AND h.sequence<?))
      ORDER BY h.createdAt DESC,h.sequence DESC LIMIT ${editorialHistoryPageSize + 1}`,
        )
        .all(owner, documentId, projectId ?? null, at, at, sequence);
    return projectEditorialHistoryPage(rows, documentId, projectId);
  }
}
