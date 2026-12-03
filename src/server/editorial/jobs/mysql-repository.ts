import type { MySQLEditorialSession } from "../mysql-session.js";
import { randomUUID } from "node:crypto";
import type { EditorialJobFailure } from "../../../shared/editorial/jobs.js";
import { EditorialError } from "../errors.js";
import {
  EditorialLeaseLost,
  type AsyncEditorialJobStore,
  type EditorialClaim,
  type EditorialJobRecord,
  type EditorialJobRow,
  type EditorialJobSpec,
} from "./contracts.js";
import { assertEditorialJobLease, editorialJobDigest, readEditorialJobRecord } from "./record.js";

/** Network work never runs in these transactions. Expiring leases fence cancelled and superseded executions. */
export class MySQLEditorialJobRepository implements AsyncEditorialJobStore {
  constructor(private db: MySQLEditorialSession) {}
  transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }
  get(owner: string, id: string): Promise<EditorialJobRecord> {
    return this.readOwned(owner, id);
  }
  private async readOwned(owner: string, id: string, lock = false): Promise<EditorialJobRecord> {
    const row = await this.db.one<EditorialJobRow>(
      "SELECT * FROM panda_force_editorial_jobs WHERE id=? AND owner=?" + (lock ? " FOR UPDATE" : ""),
      [id, owner],
    );
    if (!row) throw new EditorialError("notFound", 404);
    return readEditorialJobRecord(row);
  }
  async existing(owner: string, id: string, request: string) {
    const row = await this.db.one<EditorialJobRow>("SELECT * FROM panda_force_editorial_jobs WHERE id=?", [id]);
    if (!row) return null;
    if (row.owner !== owner) throw new EditorialError("notFound", 404);
    if (row.request !== request) throw new EditorialError("invalidInput", 409);
    return readEditorialJobRecord(row);
  }
  private async capacity(owner: string) {
    const active = (await this.db.one<{
      own: number;
      total: number;
    }>(
      "SELECT COALESCE(SUM(owner=?),0) AS own,COUNT(*) AS total FROM panda_force_editorial_jobs WHERE state IN ('queued','running')",
      [owner],
    ))!;
    if (active.own >= 32 || active.total >= 256) throw new EditorialError("unavailable", 503);
  }
  async create(owner: string, request: string, spec: EditorialJobSpec, now: number) {
    return await this.transaction(async () => {
      const existing = await this.existing(owner, spec.id, request);
      if (existing) return existing;
      await this.capacity(owner);
      const payload = JSON.stringify(spec);
      await this.db.run(
        "INSERT INTO panda_force_editorial_jobs(id,owner,documentId,request,payload,digest,state,createdAt,updatedAt,sourceProjectId) VALUES(?,?,?,?,?,?,'queued',?,?,?)",
        [
          spec.id,
          owner,
          spec.source.ref.documentId,
          request,
          payload,
          editorialJobDigest(payload),
          now,
          now,
          spec.source.ref.projectId ?? null,
        ],
      );
      return await this.get(owner, spec.id);
    });
  }
  async list(owner: string, documentId: string, projectId?: string) {
    const rows = await this.db.all<EditorialJobRow>(
      "SELECT * FROM panda_force_editorial_jobs WHERE owner=? AND documentId=? AND sourceProjectId <=> ? ORDER BY createdAt DESC,sequence DESC LIMIT 50",
      [owner, documentId, projectId ?? null],
    );
    return rows.map((row) => readEditorialJobRecord(row).job);
  }
  async claim(now: number, leaseMs: number): Promise<EditorialClaim | null> {
    return await this.db.queueTransaction(async () => {
      await this.db.run(
        `UPDATE panda_force_editorial_jobs SET state=CASE WHEN budget>0 THEN 'queued' ELSE 'failed' END,
        failure=CASE WHEN budget>0 THEN NULL ELSE 'interrupted' END,leaseToken=NULL,leaseUntil=NULL,updatedAt=?
        WHERE state='running' AND leaseUntil<=?`,
        [now, now],
      );
      const row = await this.db.one<EditorialJobRow>(
        "SELECT * FROM panda_force_editorial_jobs WHERE state='queued' ORDER BY createdAt,sequence LIMIT 1",
        [],
      );
      if (!row) return null;
      const token = randomUUID();
      await this.db.run(
        "UPDATE panda_force_editorial_jobs SET state='running',attempts=attempts+1,budget=budget-1,leaseToken=?,leaseUntil=?,updatedAt=? WHERE id=? AND state='queued'",
        [token, now + leaseMs, now, row.id],
      );
      return { ...(await this.get(row.owner, row.id)), token };
    });
  }
  async heartbeat(claim: EditorialClaim, now: number, leaseMs: number): Promise<boolean> {
    return (
      (
        await this.db.run(
          "UPDATE panda_force_editorial_jobs SET leaseUntil=?,updatedAt=? WHERE id=? AND state='running' AND leaseToken=? AND leaseUntil>?",
          [now + leaseMs, now, claim.row.id, claim.token, now],
        )
      ).changes === 1
    );
  }
  async complete(claim: EditorialClaim, now: number, proposal: () => string | Promise<string>) {
    return await this.transaction(async () => {
      const current = await this.readOwned(claim.row.owner, claim.row.id, true);
      assertEditorialJobLease(current.row, claim.token, now);
      const proposalId = await proposal();
      const updated = await this.db.run(
        "UPDATE panda_force_editorial_jobs SET state='succeeded',proposalId=?,failure=NULL,leaseToken=NULL,leaseUntil=NULL,updatedAt=? WHERE id=? AND owner=? AND state='running' AND leaseToken=? AND leaseUntil>?",
        [proposalId, now, claim.row.id, claim.row.owner, claim.token, now],
      );
      if (updated.changes !== 1) throw new EditorialLeaseLost("leaseLost");
      return (await this.get(claim.row.owner, claim.row.id)).job;
    });
  }
  async fail(claim: EditorialClaim, now: number, failure: EditorialJobFailure): Promise<boolean> {
    return (
      (
        await this.db.run(
          "UPDATE panda_force_editorial_jobs SET state='failed',failure=?,leaseToken=NULL,leaseUntil=NULL,updatedAt=? WHERE id=? AND state='running' AND leaseToken=? AND leaseUntil>?",
          [failure, now, claim.row.id, claim.token, now],
        )
      ).changes === 1
    );
  }
  async release(claim: EditorialClaim, now: number): Promise<boolean> {
    return (
      (
        await this.db.run(
          `UPDATE panda_force_editorial_jobs SET state=CASE WHEN budget>0 THEN 'queued' ELSE 'failed' END,
      failure=CASE WHEN budget>0 THEN NULL ELSE 'interrupted' END,leaseToken=NULL,leaseUntil=NULL,updatedAt=?
      WHERE id=? AND state='running' AND leaseToken=? AND leaseUntil>?`,
          [now, claim.row.id, claim.token, now],
        )
      ).changes === 1
    );
  }
  async cancel(owner: string, id: string, now: number) {
    return await this.transaction(async () => {
      await this.get(owner, id);
      await this.db.run(
        "UPDATE panda_force_editorial_jobs SET state='cancelled',failure=NULL,leaseToken=NULL,leaseUntil=NULL,updatedAt=? WHERE id=? AND state IN ('queued','running')",
        [now, id],
      );
      return (await this.get(owner, id)).job;
    });
  }
  async retried(owner: string, id: string, retryId: string) {
    await this.get(owner, id);
    return !!(await this.db.one("SELECT 1 FROM panda_force_editorial_job_retries WHERE jobId=? AND retryId=?", [
      id,
      retryId,
    ]));
  }
  async retry(owner: string, id: string, retryId: string, now: number) {
    return await this.transaction(async () => {
      const record = await this.get(owner, id);
      if (await this.retried(owner, id, retryId)) return record.job;
      if (!["failed", "cancelled"].includes(record.job.state) || record.job.generation >= 100)
        throw new EditorialError("invalidInput", 409);
      await this.capacity(owner);
      await this.db.run("INSERT INTO panda_force_editorial_job_retries(jobId,retryId) VALUES(?,?)", [id, retryId]);
      await this.db.run(
        "UPDATE panda_force_editorial_jobs SET state='queued',generation=generation+1,budget=3,failure=NULL,updatedAt=? WHERE id=?",
        [now, id],
      );
      return (await this.get(owner, id)).job;
    });
  }
}
