import { randomUUID } from "node:crypto";
import {
  defaultGenerationPolicy,
  GENERATION_LIMITS,
  generationChange,
  type KnowledgeGenerationChange,
} from "../../../shared/knowledge/generation.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import type {
  GenerationSnapshot,
  GenerationSourceIdentity,
  KnowledgeGenerationPolicyStore,
  StoredGenerationPolicy,
} from "../generation/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";

export interface GenerationPolicyRow {
  owner: string;
  project: string;
  enabled: number;
  revision: number;
  purpose: string;
  selection: string;
  dailyLimit: number;
  pendingLimit: number;
  observedCommit: string | null;
}

type PolicyValues = [
  owner: string,
  project: string,
  revision: number,
  enabled: number,
  purpose: string,
  selection: string,
  dailyLimit: number,
  pendingLimit: number,
  observedCommit: string | null,
  updatedAt: number,
];

type PolicyUpdate = ReturnType<KnowledgeGenerationPolicyStore["configure"]>;

type JobValues = [
  owner: string,
  project: string,
  documentId: string,
  version: string,
  policyRevision: number,
  operationId: string,
  state: "queued" | "observed",
  notBefore: number,
  updatedAt: number,
  sourceKind: GenerationSourceIdentity["kind"],
];

interface PolicyPersistence {
  policy(owner: string, project: string): StorageValue<GenerationPolicyRow | null>;
  next(now: number, afterOwner: string, afterProject: string): StorageValue<GenerationPolicyRow | null>;
  cancel(owner: string, project: string, now: number): StorageValue<string[]>;
  save(values: PolicyValues): StorageValue<unknown>;
  clearJobs(owner: string, project: string): StorageValue<unknown>;
  insertJob(values: JobValues): StorageValue<unknown>;
  setAdmission(owner: string, project: string, next: number | null): StorageValue<unknown>;
  failures(policy: StoredGenerationPolicy): StorageValue<number>;
  recordCheck(policy: StoredGenerationPolicy, next: number, failed: number): StorageValue<unknown>;
}

function decode(row: GenerationPolicyRow): StoredGenerationPolicy {
  const { backfill: _backfill, ...policy } = generationChange({
    enabled: row.enabled === 1,
    revision: row.revision,
    purpose: row.purpose,
    selection: JSON.parse(row.selection),
    dailyLimit: row.dailyLimit,
    pendingLimit: row.pendingLimit,
    backfill: false,
  });
  return { ...policy, owner: row.owner, project: row.project, observedCommit: row.observedCommit };
}

/** Accept only a complete metadata snapshot passed down by the source authority. */
export function generationSnapshotSources(snapshot: GenerationSnapshot): GenerationSourceIdentity[] {
  const rows = [
    ...snapshot.documents.map(({ id, version }) => ({ id, version, kind: "document" as const })),
    ...(snapshot.originals ?? []),
  ];
  if (rows.length > GENERATION_LIMITS.documents) throw new KnowledgeTaskError("budget");
  if (new Set(rows.map(({ id }) => id)).size !== rows.length) throw new KnowledgeTaskError("conflict");
  return rows;
}

export class GenerationPolicyWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;

  constructor(
    mode: M,
    private readonly persistence: PolicyPersistence,
    transactions: { reads: StorageTransaction<M>; writes: StorageTransaction<M> },
  ) {
    this.reads = new StorageSession(mode, transactions.reads, "generation policy read");
    this.writes = new StorageSession(mode, transactions.writes, "generation policy write");
  }

  policy(owner: string, project: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.persistence.policy(owner, project), (row) =>
        row ? decode(row) : { ...defaultGenerationPolicy(), owner, project, observedCommit: null },
      ),
    );
  }

  next(now: number, after?: { owner: string; project: string }) {
    return this.reads.transaction(() =>
      this.reads.step(this.persistence.next(now, after?.owner ?? "", after?.project ?? ""), (row) =>
        row ? decode(row) : null,
      ),
    );
  }

  configure(
    owner: string,
    project: string,
    value: KnowledgeGenerationChange,
    snapshot: GenerationSnapshot | null,
    now: number,
  ) {
    return this.reads.transaction<PolicyUpdate>(() => {
      if (value.enabled && !snapshot) throw new KnowledgeTaskError("conflict");
      const matched = snapshot ? generationSnapshotSources(snapshot) : [];
      return this.writes.transaction<PolicyUpdate>(() =>
        this.writes.step(this.policy(owner, project), (current) => {
          if (current.revision !== value.revision) throw new KnowledgeTaskError("conflict");
          return this.writes.step(this.persistence.cancel(owner, project, now), (cancelled) => {
            const revision = value.revision + 1;
            const jobs = value.enabled ? matched : [];
            const ready = now + 1500;
            const saved = this.writes.sequence(
              [
                () =>
                  this.persistence.save([
                    owner,
                    project,
                    revision,
                    value.enabled ? 1 : 0,
                    value.purpose,
                    JSON.stringify(value.selection),
                    value.dailyLimit,
                    value.pendingLimit,
                    snapshot?.commit ?? null,
                    now,
                  ]),
                () => this.persistence.clearJobs(owner, project),
                () =>
                  this.writes.sequence(jobs, (doc) =>
                    this.persistence.insertJob([
                      owner,
                      project,
                      doc.id,
                      doc.version,
                      revision,
                      randomUUID(),
                      value.backfill ? "queued" : "observed",
                      ready,
                      now,
                      doc.kind,
                    ]),
                  ),
                () => this.persistence.setAdmission(owner, project, value.backfill && jobs.length ? ready : null),
              ],
              (write) => write(),
            );
            return this.writes.step(saved, () =>
              this.writes.step(this.policy(owner, project), (policy) => ({ policy, cancelled })),
            );
          });
        }),
      );
    });
  }

  checked(policy: StoredGenerationPolicy, now: number, failed: boolean) {
    return this.writes.transaction<void>(() =>
      this.writes.step(failed ? this.persistence.failures(policy) : 0, (failures) => {
        const next = now + Math.min(300000, 5000 * 2 ** failures);
        return this.writes.step(this.persistence.recordCheck(policy, next, failed ? 1 : 0), () => undefined);
      }),
    );
  }
}
