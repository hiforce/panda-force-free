import { randomUUID } from "node:crypto";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import type {
  GenerationLease,
  GenerationSnapshot,
  GenerationSourceIdentity,
  StoredGenerationPolicy,
} from "../generation/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";
import { generationSnapshotSources } from "./generation-policy-workflow.js";
import { generationQueueStatements } from "./generation-queue-statements.js";

type QueryValue = string | number | null;
type SourceKey = Pick<GenerationSourceIdentity, "id" | "kind">;

interface Job {
  documentId: string;
  sourceKind: GenerationSourceIdentity["kind"];
  version: string;
  state: string;
}
interface Candidate extends Job {
  owner: string;
  project: string;
  policyRevision: number;
  operationId: string;
  failures: number;
}
interface Scope {
  owner: string;
  project: string;
  revision: number;
  purpose: string;
}
interface QueuePersistence {
  one<T>(sql: string, values: QueryValue[]): StorageValue<T | null>;
  all<T>(sql: string, values: QueryValue[]): StorageValue<T[]>;
  execute(sql: string, values: QueryValue[]): StorageValue<unknown>;
  cancel(owner: string, project: string, now: number, source: SourceKey): StorageValue<string[]>;
  leaseCurrent(lease: GenerationLease, now: number): StorageValue<boolean>;
  schedule(owner: string, project: string, floor: number): StorageValue<unknown>;
}

const MAX_FAILURES = 3;
const LEASE_MS = 30_000;
const ADMISSION_SPACING_MS = 2000;
const RECONCILE_DELAY_MS = 1500;

function planReconciliation(prior: readonly Job[], matched: readonly GenerationSourceIdentity[]) {
  const remaining = new Map(prior.map((job) => [job.documentId, job]));
  const replacements: { source: GenerationSourceIdentity; cancelledKind: SourceKey["kind"] }[] = [];
  for (const source of matched) {
    const old = remaining.get(source.id);
    remaining.delete(source.id);
    if (old && old.sourceKind === source.kind && old.version === source.version && old.state !== "excluded") continue;
    replacements.push({ source, cancelledKind: old?.sourceKind ?? source.kind });
  }
  return { replacements, removed: [...remaining.values()].filter((job) => job.state !== "excluded") };
}

/** Policy validation, version replacement and lease changes share the store's native write transaction. */
export class GenerationQueueWorkflow<M extends StorageMode> {
  private readonly session: StorageSession<M>;
  private readonly sql;

  constructor(
    mode: M,
    private readonly port: QueuePersistence,
    transaction: StorageTransaction<M>,
  ) {
    this.session = new StorageSession(mode, transaction, "knowledge generation queue");
    this.sql = generationQueueStatements(mode === "sync" ? "sqlite" : "mysql");
  }

  reconcile(policy: StoredGenerationPolicy, snapshot: GenerationSnapshot, now: number) {
    return this.session.transaction(() => {
      const matched = generationSnapshotSources(snapshot);
      const scope = [policy.owner, policy.project];
      return this.session.step(
        this.port.one(this.sql.policyCurrent, [...scope, policy.revision, policy.observedCommit]),
        (current) => {
          if (!current) throw new KnowledgeTaskError("conflict");
          return this.session.step(this.port.all<Job>(this.sql.jobs, scope), (prior) =>
            this.reconcileJobs(policy, snapshot.commit, planReconciliation(prior, matched), now),
          );
        },
      );
    });
  }

  private reconcileJobs(
    policy: StoredGenerationPolicy,
    commit: string,
    { replacements, removed }: ReturnType<typeof planReconciliation>,
    now: number,
  ) {
    const { owner, project, revision } = policy;
    const cancelled: string[] = [];
    const replace = this.session.sequence(replacements, ({ source, cancelledKind }) =>
      this.session.step(this.port.cancel(owner, project, now, { id: source.id, kind: cancelledKind }), (ids) => {
        cancelled.push(...ids);
        return this.port.execute(this.sql.replace, [
          owner,
          project,
          source.id,
          source.version,
          revision,
          randomUUID(),
          now + RECONCILE_DELAY_MS,
          now,
          source.kind,
        ]);
      }),
    );
    const remove = this.session.step(replace, () =>
      this.session.sequence(removed, (job) =>
        this.session.step(
          this.port.cancel(owner, project, now, { id: job.documentId, kind: job.sourceKind }),
          (ids) => {
            cancelled.push(...ids);
            return this.port.execute(this.sql.remove, [owner, project, job.documentId]);
          },
        ),
      ),
    );
    const commitSnapshot = this.session.step(remove, () =>
      this.port.execute(this.sql.commitSnapshot, [commit, owner, project, revision]),
    );
    const schedule = this.session.step(commitSnapshot, () => this.port.schedule(owner, project, now));
    return this.session.step(schedule, () => cancelled);
  }

  claim(now: number) {
    return this.session.transaction<GenerationLease | null>(() =>
      this.session.step(this.port.one<Scope>(this.sql.duePolicy, [now]), (scope) => {
        if (!scope) return null;
        const values = [scope.owner, scope.project, scope.revision, now, MAX_FAILURES];
        return this.session.step(this.port.one<Candidate>(this.sql.expired, values), (expired) =>
          this.session.step(expired ?? this.port.one<Candidate>(this.sql.ready, values), (row) =>
            this.claimJob(scope, row, now),
          ),
        );
      }),
    );
  }

  private claimJob(scope: Scope, row: Candidate | null, now: number): StorageValue<GenerationLease | null> {
    const { owner, project, purpose } = scope;
    const schedule = () => this.port.schedule(owner, project, now + ADMISSION_SPACING_MS);
    if (!row) return this.session.step(schedule(), () => null);
    const failures = row.failures + (row.state === "claimed" ? 1 : 0);
    const token = failures < MAX_FAILURES ? randomUUID() : null;
    const recorded = this.port.execute(this.sql.claim, [
      token ? "claimed" : "failed",
      token,
      token ? now + LEASE_MS : null,
      failures,
      now,
      row.owner,
      row.project,
      row.documentId,
    ]);
    return this.session.step(recorded, () =>
      this.session.step(
        schedule(),
        () =>
          token && {
            owner: row.owner,
            project: row.project,
            source: { id: row.documentId, kind: row.sourceKind, version: row.version },
            policyRevision: row.policyRevision,
            operationId: row.operationId,
            token,
            purpose,
          },
      ),
    );
  }

  heartbeat(lease: GenerationLease, now: number) {
    return this.session.transaction<void>(() =>
      this.session.step(this.port.leaseCurrent(lease, now), (current) => {
        if (!current) throw new KnowledgeTaskError("leaseLost");
        return this.session.step(
          this.port.execute(this.sql.heartbeat, [
            now + LEASE_MS,
            lease.owner,
            lease.project,
            lease.source.id,
            lease.token,
          ]),
          () => undefined,
        );
      }),
    );
  }

  release(lease: GenerationLease, now: number, retryAt: number, failed = false, pauseScope = false) {
    return this.session.transaction<void>(() =>
      this.session.step(this.port.leaseCurrent(lease, now), (current) => {
        if (!current) return;
        const failure = failed ? 1 : 0;
        const updated = this.port.execute(this.sql.release, [
          failure,
          MAX_FAILURES,
          failure,
          retryAt,
          now,
          lease.owner,
          lease.project,
          lease.source.id,
          lease.token,
        ]);
        return this.session.step(updated, () =>
          this.session.step(
            this.port.schedule(lease.owner, lease.project, pauseScope ? retryAt : now + ADMISSION_SPACING_MS),
            () => undefined,
          ),
        );
      }),
    );
  }
}
