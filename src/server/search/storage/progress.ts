import type { Database } from "bun:sqlite";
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
export class SearchProgressStore {
  constructor(
    private db: Database,
    private now = Date.now,
  ) {}
  start(row: SearchJobRow) {
    this.db
      .query(
        `INSERT INTO search_progress VALUES(?,?,?,'reading',0,NULL,?,?,NULL)
      ON CONFLICT(key) DO UPDATE SET token=excluded.token,phase='reading',completed=0,total=NULL,
      startedAt=CASE WHEN requested=excluded.requested THEN startedAt ELSE excluded.startedAt END,
      requested=excluded.requested,updatedAt=excluded.updatedAt,finishedAt=NULL`,
      )
      .run(row.key, row.requested, row.token, this.now(), this.now());
  }
  update(row: SearchJobRow, value: BuildUpdate) {
    const values = searchProgressUpdate(row, value, () => this.now());
    if (!values) return false;
    return (
      this.db
        .query(
          `UPDATE search_progress SET phase=?,completed=?,total=?,updatedAt=?
      WHERE key=? AND token=? AND requested=? AND finishedAt IS NULL
      AND ${searchProgressStageOrder}<=?
      AND (phase!=? OR completed<=?)
      AND EXISTS(SELECT 1 FROM search_scopes s WHERE s.key=search_progress.key AND s.token=? AND s.requested=? AND s.revision=? AND s.state='running')`,
        )
        .run(...values).changes === 1
    );
  }
  finish(row: SearchJobRow, phase: "ready" | "failed") {
    this.db
      .query("UPDATE search_progress SET phase=?,updatedAt=?,finishedAt=? WHERE key=? AND token=? AND requested=?")
      .run(phase, this.now(), this.now(), row.key, row.token, row.requested);
  }
  view(row: SearchJobRow | null): SearchBuildProgress | null {
    if (!canReadSearchProgress(row)) return null;
    const p = this.db.query<ProgressRow, [string]>("SELECT * FROM search_progress WHERE key=?").get(row.key);
    return viewSearchProgress(row, p);
  }
}
