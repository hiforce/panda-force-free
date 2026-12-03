import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";

import type { SearchBuildProgress } from "../../../shared/search/contracts.js";
import type { SearchJobRow } from "../state.js";
import {
  canReadSearchProgress,
  searchProgressStageOrder,
  searchProgressUpdate,
  viewSearchProgress,
  type BuildUpdate,
  type ProgressRow,
} from "./progress-records.js";
export type { BuildUpdate } from "./progress-records.js";

/** Progress is bounded durable job metadata, fenced by the exact request and worker lease. */
export class MySQLSearchProgressStore {
  constructor(
    private db: MySQLMetadataContext,
    private now = Date.now,
  ) {}
  async start(row: SearchJobRow) {
    return await this.db.atomic(async () => {
      await this.db.execute(
        `INSERT INTO panda_force_search_progress VALUES(?,?,?,'reading',0,NULL,?,?,NULL)
      ON DUPLICATE KEY UPDATE token=VALUES(token),phase='reading',completed=0,total=NULL,
      startedAt=CASE WHEN requested=VALUES(requested) THEN startedAt ELSE VALUES(startedAt) END,
      requested=VALUES(requested),updatedAt=VALUES(updatedAt),finishedAt=NULL`,
        [row.key, row.requested, row.token, this.now(), this.now()],
      );
    });
  }
  async update(row: SearchJobRow, value: BuildUpdate) {
    return await this.db.atomic(async () => {
      const values = searchProgressUpdate(row, value, () => this.now());
      if (!values) return false;
      return (
        (
          await this.db.execute(
            `UPDATE panda_force_search_progress SET phase=?,completed=?,total=?,updatedAt=?
      WHERE \`key\`=? AND token=? AND requested=? AND finishedAt IS NULL
      AND ${searchProgressStageOrder}<=?
      AND (phase!=? OR completed<=?)
      AND EXISTS(SELECT 1 FROM panda_force_search_scopes s WHERE s.\`key\`=panda_force_search_progress.\`key\` AND s.token=? AND s.requested=? AND s.revision=? AND s.state='running')`,
            [...values],
          )
        ).changes === 1
      );
    });
  }
  async finish(row: SearchJobRow, phase: "ready" | "failed") {
    return await this.db.atomic(async () => {
      await this.db.execute(
        "UPDATE panda_force_search_progress SET phase=?,updatedAt=?,finishedAt=? WHERE `key`=? AND token=? AND requested=?",
        [phase, this.now(), this.now(), row.key, row.token, row.requested],
      );
    });
  }
  async view(row: SearchJobRow | null): Promise<SearchBuildProgress | null> {
    return await this.db.atomic(async () => {
      if (!canReadSearchProgress(row)) return null;
      const p = await this.db.one<ProgressRow>("SELECT * FROM panda_force_search_progress WHERE `key`=?", [row.key]);
      return viewSearchProgress(row, p);
    });
  }
}
