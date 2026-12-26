import { recover } from "../../shared/operation-diagnostics.js";
import { appendMemoryVersions } from "./timeline.js";
import { randomUUID } from "node:crypto";
import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryEntry, MemoryCleanupItem, MemoryCleanupView } from "../../shared/project-memory/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { namespace } from "./records.js";
import { decode, save } from "./storage/values.js";
import { describeMemory } from "./projection.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryIndexes } from "./indexes.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import type { ModelReviewPort } from "./model-review.js";
import type { MemoryArchiveAuthorize } from "./portability.js";
import { fingerprint, ledgerKind, type Batch, type Change, type Groups } from "./consolidation-ledger.js";
import { candidates, parseChanges, verificationQueue, verifiedChanges } from "./consolidation-plan.js";
const kind = "memory-consolidation-job";
const jobKey = (bucket: string) => "memory-cleanup:" + bucket;
const logKey = (bucket: string, id: string) => "memory-changes:" + bucket + ":" + id;
type Job = {
  owner: string;
  project: string;
  enabled: boolean;
  smart?: boolean;
  scanDue?: number;
  due: number;
  cursor: number;
  lease?: string;
  manual?: boolean;
  sweep?: boolean;
  queued?: Batch[];
  retries?: number;
  failure?: "timeout" | "output" | "runtime";
  resume?: boolean;
  size?: number;
  checked?: number;
  scanned: number;
  pending?: Batch;
  failed?: boolean;
};
const stale = () => new HarnessError("conflict", 409);
function preview(change: Change, groups: Groups): MemoryCleanupItem {
  if (change.signature !== fingerprint(groups, change.ids)) throw stale();
  return {
    kind: change.kind,
    before: change.ids.map((id) => describeMemory(id, groups.get(id)!)),
    value: change.value,
    reason: change.reason,
  };
}
function selectChanges(batch: Batch, choices: unknown[], groups: Groups) {
  const accepted: Change[] = [],
    deferred: Change[] = [];
  for (const [i, c] of batch.changes.entries()) {
    const choice: unknown = choices[i];
    if (choice === false) continue;
    if (choice === null) {
      deferred.push(c);
      continue;
    }
    const item = preview(c, groups);
    if (c.kind === "conflict") {
      const selected = item.before.find((e) => e.id === choice);
      if (!selected?.value) throw stale();
      c.value = selected.value;
      c.ids = [selected.id, ...c.ids.filter((id) => id !== selected.id)];
      c.signature = fingerprint(groups, c.ids);
    } else if (choice !== true) throw stale();
    accepted.push(c);
  }
  return { accepted, deferred };
}
function planWork(job: Job, groups: Groups, policy: number) {
  const batches = [job.pending, ...(job.queued ?? [])].flatMap((b) => {
    if (!b || b.policy !== policy) return [];
    const changes = b.changes.filter((c) => fingerprint(groups, c.ids) === c.signature);
    return changes.length ? [{ ...b, changes }] : [];
  });
  [job.pending, ...job.queued] = batches;
  const automatic = !job.manual && job.enabled;
  const review = automatic && job.smart ? verificationQueue(batches, groups) : undefined;
  if (review && !review.checks.length) for (const b of batches) if (review.reviewed.includes(b.id)) b.reviewed = true;
  // A pending decision reserves its own facts only.
  const free = new Map(groups);
  if (automatic) for (const b of batches) for (const c of b.changes) for (const id of c.ids) free.delete(id);
  return {
    verify: review?.checks.length ? review : undefined,
    ...candidates(review?.checks.length ? new Map() : free, job.cursor, job.size),
  };
}
function retainUnverified(job: Job, changes: Change[], reviewed: string[]) {
  const accepted = new Set(changes.map((c) => c.signature));
  const batches = [job.pending, ...(job.queued ?? [])].flatMap((b) => {
    if (!b) return [];
    if (!reviewed.includes(b.id)) return [b];
    const remaining = b.changes.filter((c) => !accepted.has(c.signature));
    return remaining.length ? [{ ...b, changes: remaining, reviewed: true }] : [];
  });
  return batches;
}
function schedule(job: Job, body: Record<string, unknown>, available: boolean, now: number) {
  if (typeof body.enabled !== "boolean" || (body.enabled && !available)) throw stale();
  job.enabled = body.enabled;
  job.smart = job.enabled && (body.smart === true || (body.smart === undefined && !!job.smart));
  delete job.scanDue;
  if (!job.enabled) {
    delete job.lease;
    delete job.manual;
  }
  job.due = job.smart ? 0 : now + 1800000;
}
function undoTarget(id: unknown, batches: Batch[], effective: Map<string, MemoryEntry[][]>) {
  const batch = batches.find((b) => b.id === id && !b.undone);
  if (!batch || !effective.get(batch.id)?.some((x) => x.length)) throw stale();
  // Never roll back later dependent approvals implicitly.
  const affected = new Set(batch.changes.flatMap((c) => c.ids));
  if (
    batches
      .slice(batches.indexOf(batch) + 1)
      .some((later) =>
        later.changes.some((c, i) => effective.get(later.id)?.[i]?.length && c.ids.some((id) => affected.has(id))),
      )
  )
    throw stale();
  return batch;
}
function changeHistory(
  view: MemoryCleanupView,
  batches: Batch[],
  effective: Map<string, MemoryEntry[][]>,
  page: number,
) {
  view.automaticCount = batches
    .filter((b) => b.automatic && !b.undone)
    .reduce((n, b) => n + (effective.get(b.id)?.filter((items) => items.length).length ?? 0), 0);
  view.page = Math.min(page, Math.max(0, Math.ceil(batches.length / 8) - 1));
  view.more = (view.page + 1) * 8 < batches.length;
  const newestFirst = [...batches].reverse();
  view.history = newestFirst.slice(view.page * 8, view.page * 8 + 8).map((b) => ({
    id: b.id,
    at: b.applied!,
    automatic: !!b.automatic,
    undone: !!b.undone,
    blocked: newestFirst
      .slice(0, newestFirst.indexOf(b))
      .some((later) =>
        later.changes.some(
          (c, i) =>
            effective.get(later.id)?.[i]?.length && c.ids.some((id) => b.changes.some((old) => old.ids.includes(id))),
        ),
      ),
    items: b.changes.flatMap((c, i) => {
      const before = effective.get(b.id)?.[i];
      return before?.length ? [{ kind: c.kind, before, value: c.value, reason: c.reason }] : [];
    }),
  }));
}
function reviewResult(job: Job, changes: Change[], task: ReturnType<typeof planWork>, policy: number, created: number) {
  const automatic = !job.manual && job.enabled;
  const safe = changes.filter((c) => automatic && c.duplicate);
  const reserved = new Set([job.pending, ...(job.queued ?? [])].flatMap((b) => b?.changes.flatMap((c) => c.ids) ?? []));
  const review = changes.filter((c) => !safe.includes(c) && !c.ids.some((id) => reserved.has(id)));
  if (review.length) {
    const proposal = { id: randomUUID(), changes: review, policy, created };
    if (job.pending) (job.queued ??= []).push(proposal);
    else job.pending = proposal;
  }
  job.checked = created;
  job.scanned = job.sweep ? task.through : task.entries.length;
  job.cursor = task.next;
  job.due = created + (task.next ? 1800000 : 86400000);
  if (automatic && job.smart) {
    job.scanDue = job.due;
    if (review.some((c) => c.kind === "merge")) job.due = 0;
  }
  job.failed = false;
  delete job.failure;
  job.retries = 0;
  if (job.sweep && task.next) {
    job.due = 0;
  } else {
    delete job.manual;
    delete job.sweep;
  }
  return safe;
}
function checkCommand(job: Job, body: Record<string, unknown>, revision: number) {
  if (revision !== body.revision) throw stale();
  if (
    (job.manual || job.lease) &&
    body.action !== "stop" &&
    !(body.action === "schedule" && body.enabled === false && !job.manual)
  )
    throw stale();
}
function retryJob(job: Job, started: number, parsing: boolean, error: unknown, now: number) {
  const timedOut =
    (started > 0 && Date.now() - started >= 150000) || (error instanceof Error && error.name === "TimeoutError");
  job.failure = timedOut ? "timeout" : parsing || error instanceof SyntaxError ? "output" : "runtime";
  if (timedOut) job.size = Math.max(8, Math.floor((job.size ?? 32) / 2));
  if ((job.sweep || timedOut) && (job.retries ?? 0) < 2) {
    job.retries = (job.retries ?? 0) + 1;
    job.due = timedOut ? 0 : now + 30000;
    return timedOut;
  }
  if (job.sweep) job.resume = true;
  delete job.sweep;
  delete job.manual;
  job.failed = true;
  job.due = now + 1800000;
  return false;
}
async function configure(
  job: Job,
  body: Record<string, unknown>,
  selection: boolean,
  policy: number,
  now: number,
  evidence: ProjectMemoryEvidence,
  tx: RecordTransaction,
) {
  switch (body.action) {
    case "stop":
      delete job.manual;
      delete job.lease;
      delete job.sweep;
      job.due = now + 1800000;
      break;
    case "resume":
      if (!job.resume || !selection) throw stale();
      delete job.resume;
      job.manual = job.sweep = true;
      job.due = 0;
      job.retries = 0;
      job.failed = false;
      delete job.failure;
      break;
    case "all":
      if (!selection || job.pending || job.queued?.length) throw stale();
      delete job.resume;
      delete job.failure;
      job.sweep = true;
      job.manual = true;
      job.cursor = 0;
      job.scanned = 0;
      job.failed = false;
      job.retries = 0;
      job.due = 0;
      break;
    case "schedule":
      schedule(job, body, !!selection, now);
      break;
    case "scan":
      if (!selection || job.lease || job.manual) throw stale();
      if (job.pending && job.pending.policy === policy) {
        const { groups } = await evidence.read(job.owner, job.project, tx);
        if (job.pending.changes.every((c) => fingerprint(groups, c.ids) === c.signature)) throw stale();
      }
      delete job.pending;
      if (job.queued?.length) {
        job.pending = job.queued.shift();
        break;
      }
      delete job.sweep;
      delete job.failure;
      delete job.resume;
      job.retries = 0;
      job.manual = true;
      job.failed = false;
      job.due = 0;
      break;
    case "dismiss":
      if (!job.pending || job.pending.id !== body.id) throw stale();
      job.pending = job.queued?.shift();
      break;
    default:
      throw new HarnessError("invalidInput");
  }
}
async function assessWork(
  models: ModelReviewPort,
  owner: string,
  task: ReturnType<typeof planWork> & { selection: Parameters<ModelReviewPort["resolve"]>[1]; language: string },
  signal: AbortSignal,
  now: number,
) {
  return task.verify
    ? models.consolidate!(owner, task.selection, { proposals: task.verify.proposals }, signal, true)
    : task.entries.length
      ? models.consolidate!(owner, task.selection, { language: task.language, now: now, facts: task.input }, signal)
      : { changes: [] };
}
export class MemoryConsolidation {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private more = false;
  constructor(
    private store: RecordStore,
    private evidence: ProjectMemoryEvidence,
    private policies: MemoryPolicyStore,
    private indexes: ProjectMemoryIndexes,
    private now: () => number,
    private signal: AbortSignal,
    private models?: ModelReviewPort,
    private authorize?: MemoryArchiveAuthorize,
  ) {}
  private async get(tx: RecordTransaction, owner: string, project: string) {
    const bucket = namespace(owner, project);
    const row = await tx.get(jobKey(bucket));
    const job: Job = decode<Job>(row) ?? { owner, project, enabled: false, due: 0, cursor: 0, scanned: 0 };
    const policy = await this.policies.policy(owner, project, tx);
    const selection = policy.write && policy.model.enabled && this.models?.consolidate ? policy.model.selection : null;
    return { job, bucket, revision: row?.revision ?? 0, selection, policy: policy.revision };
  }
  private persist(tx: RecordTransaction, bucket: string, job: Job) {
    return save(tx, jobKey(bucket), kind, bucket, job);
  }
  async view(owner: string, project: string, page = 0): Promise<MemoryCleanupView> {
    return this.store.transaction(async (tx) => {
      const { job, revision, selection, policy } = await this.get(tx, owner, project);
      const view: MemoryCleanupView = {
        revision,
        enabled: job.enabled,
        smart: job.enabled && !!job.smart,
        suggestions: [job.pending, ...(job.queued ?? [])].reduce((n, b) => n + (b?.changes.length ?? 0), 0),
        available: !!selection,
        background: !!job.lease && !job.manual,
        running: !!(job.lease || job.manual),
        checked: job.checked,
        scanned: job.scanned,
        pendingCount: (job.pending ? 1 : 0) + (job.queued?.length ?? 0),
        failed: !!job.failed,
        failure: job.failure,
        resume: job.resume,
        history: [],
      };
      if (!revision) return view;
      const { groups, batches, effective } = await this.evidence.read(owner, project, tx);
      if (job.pending) {
        if (
          job.pending.policy === policy &&
          job.pending.changes.every((c) => fingerprint(groups, c.ids) === c.signature)
        )
          view.pending = { id: job.pending.id, items: job.pending.changes.map((c) => preview(c, groups)) };
        else view.failed = true;
      }
      changeHistory(view, batches, effective, page);
      return view;
    });
  }
  async command(owner: string, project: string, body: Record<string, unknown>) {
    await this.authorize?.(owner, project, "contribute");
    await this.store.transaction(async (tx) => {
      const { job, bucket, revision, policy, selection } = await this.get(tx, owner, project);
      checkCommand(job, body, revision);
      switch (body.action) {
        case "apply": {
          const batch = job.pending;
          if (
            !selection ||
            !batch ||
            batch.id !== body.id ||
            batch.policy !== policy ||
            !Array.isArray(body.choices) ||
            body.choices.length !== batch.changes.length
          )
            throw stale();
          const { groups } = await this.evidence.read(owner, project, tx);
          const { accepted, deferred } = selectChanges(batch, body.choices, groups);
          if (!accepted.length && (!deferred.length || !job.queued?.length)) throw stale();
          if (accepted.length) await this.publish(tx, bucket, job, { ...batch, changes: accepted });
          if (deferred.length) (job.queued ??= []).push({ ...batch, id: randomUUID(), changes: deferred });
          job.pending = job.queued?.shift();
          break;
        }
        case "undo": {
          const { batches, effective } = await this.evidence.read(owner, project, tx);
          const batch = undoTarget(body.id, batches, effective);
          // Remove only this projection. New source evidence is never overwritten.
          batch.undone = this.now();
          await save(tx, logKey(bucket, batch.id), ledgerKind, bucket, batch);
          await this.track(tx, bucket, job, batch);
          delete job.lease;
          delete job.manual;
          job.enabled = false;
          job.smart = false;
          break;
        }
        default:
          await configure(job, body, !!selection, policy, this.now(), this.evidence, tx);
      }
      await this.persist(tx, bucket, job);
    });
    const view = await this.view(owner, project);
    if (body.action === "scan" || body.action === "all" || body.action === "resume") this.wake();
    return view;
  }
  private async publish(tx: RecordTransaction, bucket: string, job: Job, batch: Batch) {
    batch.applied = this.now();
    await save(tx, logKey(bucket, batch.id), ledgerKind, bucket, batch);
    await this.track(tx, bucket, job, batch);
  }
  private async track(tx: RecordTransaction, bucket: string, job: Job, batch: Batch) {
    const ids = batch.changes.flatMap((c) => c.ids);
    const { groups } = await this.evidence.read(job.owner, job.project, tx);
    await appendMemoryVersions(tx, bucket, ids, groups, this.now(), "learn", new Set(ids));
    await this.indexes.dirty(tx, job.owner, job.project);
  }
  start() {
    if (this.timer || !this.models?.consolidate) return;
    this.timer = setInterval(() => this.wake(), 60000);
    this.timer.unref();
    this.wake();
  }
  wake() {
    if (this.running || this.signal.aborted) return;
    this.running = this.tick()
      .catch(recover("project-memory/consolidation#417"))
      .finally(() => {
        this.running = undefined;
        if (this.more && !this.signal.aborted) {
          this.more = false;
          this.wake();
        }
      });
  }
  async close() {
    clearInterval(this.timer);
    await this.running;
  }
  private claim(owner: string, project: string, token: string) {
    return this.store.transaction(async (tx) => {
      const { job, bucket, selection, policy } = await this.get(tx, owner, project);
      if ((!job.manual && !job.enabled) || job.due > this.now()) return;
      job.due = this.now() + 180000;
      if (!selection) {
        job.failed = true;
        delete job.lease;
        delete job.manual;
        job.due = this.now() + 3600000;
        await this.persist(tx, bucket, job);
        return;
      }
      const { groups } = await this.evidence.read(owner, project, tx);
      const plan = planWork(job, groups, policy);
      job.lease = token;
      await this.persist(tx, bucket, job);
      const language = (await this.policies.effectiveLanguage(owner, project, tx)).language;
      return {
        policy,
        selection,
        language,
        groups,
        ...plan,
      };
    });
  }
  private async dueJobs() {
    return (await this.store.list(kind))
      .map((r) => decode<Job>(r)!)
      .filter((j) => (j.manual || j.enabled) && j.due <= this.now())
      .sort((a, b) => Number(!!b.manual) - Number(!!a.manual) || a.due - b.due);
  }
  async tick() {
    const jobs = await this.dueJobs();
    for (const { owner, project } of jobs.slice(0, 4)) {
      if (this.signal.aborted) return;
      const token = randomUUID();
      let started = 0;
      let parsing = false;
      try {
        await this.authorize?.(owner, project, "contribute");
        const task = await this.claim(owner, project, token);
        if (!task) continue;
        started = Date.now();
        const raw = await assessWork(this.models!, owner, task, this.signal, this.now());
        parsing = true;
        const changes = task.verify
          ? verifiedChanges(raw, task.verify.checks)
          : parseChanges(raw, task.entries, task.groups);
        parsing = false;
        this.signal.throwIfAborted();
        await this.authorize?.(owner, project, "contribute");
        await this.store.transaction(async (tx) => {
          const { job, bucket, selection, policy } = await this.get(tx, owner, project);
          if (job.lease !== token) return;
          if (!selection || task.policy !== policy) throw stale();
          const { groups } = await this.evidence.read(owner, project, tx);
          for (const c of changes) preview(c, groups);
          const automatic = !job.manual && job.enabled;
          if (task.verify) {
            if (!automatic || !job.smart) throw stale();
            const batches = retainUnverified(job, changes, task.verify.reviewed);
            if (changes.length)
              await this.publish(tx, bucket, job, {
                id: randomUUID(),
                changes,
                policy,
                created: this.now(),
                automatic: true,
              });
            [job.pending, ...job.queued] = batches;
            job.due = batches.some((b) => !b.reviewed) ? 0 : (job.scanDue ?? 0);
            delete job.lease;
            job.failed = false;
            delete job.failure;
            job.retries = 0;
            await this.persist(tx, bucket, job);
            return;
          }
          const created = this.now();
          const safe = reviewResult(job, changes, task, policy, created);
          if (safe.length)
            await this.publish(tx, bucket, job, { id: randomUUID(), changes: safe, policy, created, automatic: true });
          if (job.sweep && task.next) this.more = true;
          delete job.lease;
          await this.persist(tx, bucket, job);
        });
      } catch (error) {
        await this.store.transaction(async (tx) => {
          const { job, bucket } = await this.get(tx, owner, project);
          if (job.lease !== token && (job.lease || job.due > this.now())) return;
          delete job.lease;
          if (retryJob(job, started, parsing, error, this.now())) this.more = true;
          await this.persist(tx, bucket, job);
        });
      }
    }
  }
}
