import type { MySQLEditorialSession } from "../mysql-session.js";
import type { EditorialProposal } from "../../../shared/editorial/contracts.js";
import {
  editorialHistoryPageSize,
  encodeEditorialHistory,
  projectEditorialHistoryPage,
  readEditorialHistoryCursor,
  type EditorialHistoryRow,
} from "./projection.js";

/** A small independent projection keeps pagination off the immutable proposal and receipt blobs. */
export class MySQLEditorialHistoryRepository {
  constructor(private db: MySQLEditorialSession) {}
  async insert(owner: string, proposal: EditorialProposal) {
    const { payload, digest } = encodeEditorialHistory(proposal);
    await this.db.run(
      `INSERT INTO panda_force_editorial_history(id,owner,documentId,payload,digest,createdAt,sequence)
      SELECT id,owner,documentId,?,?,createdAt,sequence FROM panda_force_editorial_proposals WHERE id=? AND owner=?`,
      [payload, digest, proposal.id, owner],
    );
    // The projection retains the immutable source scope for pagination.
    if (proposal.source.projectId !== undefined)
      await this.db.run("UPDATE panda_force_editorial_history SET sourceProjectId=? WHERE id=?", [
        proposal.source.projectId,
        proposal.id,
      ]);
  }
  async page(owner: string, documentId: string, before: string | null, projectId?: string) {
    const [at, sequence] = readEditorialHistoryCursor(before),
      rows = await this.db.all<EditorialHistoryRow>(
        `SELECT h.id,h.payload,h.digest,h.createdAt,h.sequence,EXISTS(SELECT 1 FROM panda_force_editorial_applications a WHERE a.proposalId=h.id) AS applied
      FROM panda_force_editorial_history h WHERE h.owner=? AND h.documentId=? AND h.sourceProjectId <=> ? AND (h.createdAt<? OR (h.createdAt=? AND h.sequence<?))
      ORDER BY h.createdAt DESC,h.sequence DESC LIMIT ${editorialHistoryPageSize + 1}`,
        [owner, documentId, projectId ?? null, at, at, sequence],
      );
    return projectEditorialHistoryPage(rows, documentId, projectId);
  }
}
