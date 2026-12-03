import { randomUUID } from "node:crypto";
import type { CapturedPackageSource } from "../../../shared/packages/sources/snapshot.js";
import {
  SourceStageError,
  type SourceStageFailure,
  type SourceStagePurpose,
  type SourceStageState,
} from "../../../shared/packages/stages/contracts.js";
import { StorageSession, type StorageMode, type StorageValue } from "../../../shared/storage/session.js";
import {
  SourceStageRecords,
  type SourceStageConnection,
  type SourceStageTablePrefix,
  type SourceStageUsage,
} from "./ledger-records.js";
import type { SourceStageClaim, SourceStageCreation } from "./ports.js";
import { stageCapacity, stageView, type SourceStageCapacity, type SourceStageRow } from "./records.js";

function expectRevision(row: SourceStageRow, revision: number) {
  if (row.revision !== revision) throw new SourceStageError("stageConflict");
}

function requireClaim(row: SourceStageRow, claim: SourceStageClaim, now: number) {
  if (row.token !== claim.token || row.expiresAt === null || row.expiresAt <= now)
    throw new SourceStageError("stageConflict");
}

function replayStage(row: SourceStageRow | null, fingerprint: string) {
  if (!row) return null;
  if (row.fingerprint !== fingerprint) throw new SourceStageError("stageConflict");
  return stageView(row);
}

function requireCapacity(capacity: SourceStageCapacity, bytes: number, usage: SourceStageUsage, records: number) {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    usage.ownBytes + bytes > capacity.ownerBytes ||
    usage.allBytes + bytes > capacity.globalBytes ||
    usage.ownItems >= capacity.ownerItems ||
    usage.allItems >= capacity.globalItems ||
    records >= 65536
  )
    throw new SourceStageError("stageCapacity");
}

function settle(row: SourceStageRow, state: SourceStageState, now: number, failure: SourceStageFailure | null = null) {
  row.state = state;
  row.failure = failure;
  row.token = null;
  row.expiresAt = null;
  row.updatedAt = now;
}

function completeStage(row: SourceStageRow, source: CapturedPackageSource, bytes: number, now: number) {
  if (row.digest !== source.digest || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > row.reservedBytes)
    throw new SourceStageError("stageConflict");
  row.origin = JSON.stringify(source.descriptor.origin);
  row.reservedBytes = bytes;
  settle(row, "ready", now);
}

function requireExpired(row: SourceStageRow, now: number) {
  if (row.expiresAt !== null && row.expiresAt > now) throw new SourceStageError("stageBusy");
}

type TerminalState = "cancelled" | "removing" | "removed";

/** Runs the same lifecycle under SQLite immediate writes or native MySQL guard transactions. */
export class SourceStageLedger<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly records: SourceStageRecords<M>;
  private readonly capacity: SourceStageCapacity;

  constructor(mode: M, db: SourceStageConnection<M>, prefix: SourceStageTablePrefix, capacity?: SourceStageCapacity) {
    this.reads = new StorageSession(mode, db.read, "source stage read");
    this.writes = new StorageSession(mode, db.write, "source stage write");
    this.records = new SourceStageRecords(mode, db, prefix);
    this.capacity = stageCapacity(capacity);
  }

  read(actor: string, id: string) {
    return this.reads.transaction(() => this.reads.step(this.records.require(actor, id), stageView));
  }

  list(actor: string, purpose: SourceStagePurpose) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.list(actor, purpose), (rows) => rows.map(stageView)),
    );
  }

  candidates(now: number) {
    return this.reads.transaction(() => this.records.candidates(now));
  }

  events(actor: string, id: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.require(actor, id), () => this.records.events(id)),
    );
  }

  operation(actor: string, operationId: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.operation(actor, operationId), (row) => (row ? stageView(row) : null)),
    );
  }

  replay(actor: string, operationId: string, fingerprint: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.records.operation(actor, operationId), (row) => replayStage(row, fingerprint)),
    );
  }

  private reserve(stage: SourceStageCreation, prepare: (id: string) => void, usage: SourceStageUsage) {
    return this.writes.step(this.records.count(), (count) => {
      requireCapacity(this.capacity, stage.reservedBytes, usage, count);
      return this.writes.step(this.records.insert(stage), () => {
        // This prepares an empty namespace synchronously; source bodies are handled outside SQL.
        prepare(stage.id);
        return this.writes.step(this.records.require(stage.actor, stage.id), (row) =>
          this.writes.step(this.records.emit(row), () => stageView(row)),
        );
      });
    });
  }

  create(stage: SourceStageCreation, prepare: (id: string) => void) {
    return this.writes.transaction(() =>
      this.writes.step(
        this.records.operation(stage.actor, stage.operationId),
        (row) =>
          replayStage(row, stage.fingerprint) ??
          this.writes.step(this.records.usage(stage.actor), (usage) => this.reserve(stage, prepare, usage!)),
      ),
    );
  }

  private byStage<T>(actor: string, id: string, change: (row: SourceStageRow) => StorageValue<T>) {
    return this.writes.transaction(() => this.writes.step(this.records.require(actor, id), change));
  }

  private lease(row: SourceStageRow, state: "acquiring" | "uploading", now: number, leaseMs: number) {
    const token = randomUUID();
    const expiresAt = now + leaseMs;
    row.state = state;
    row.token = token;
    row.expiresAt = expiresAt;
    row.updatedAt = now;
    return this.writes.step(this.records.save(row), (stage) => Object.freeze({ stage, token, expiresAt }));
  }

  claim(actor: string, id: string, revision: number, now: number, leaseMs: number) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (!["reserved", "uploaded"].includes(row.state)) throw new SourceStageError("stageBusy");
      return this.lease(row, "acquiring", now, leaseMs);
    });
  }

  claimUpload(actor: string, id: string, revision: number, now: number, leaseMs: number) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (row.state !== "reserved" || stageView(row).request.source.kind !== "zip-upload")
        throw new SourceStageError("stageConflict");
      return this.lease(row, "uploading", now, leaseMs);
    });
  }

  uploaded(actor: string, claim: SourceStageClaim, now: number) {
    return this.byStage(actor, claim.stage.id, (row) => {
      requireClaim(row, claim, now);
      if (row.state !== "uploading") throw new SourceStageError("stageConflict");
      settle(row, "uploaded", now);
      return this.records.save(row);
    });
  }

  restoreUpload(actor: string, id: string, revision: number, now: number) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (row.state !== "failed" || row.digest !== null || stageView(row).request.source.kind !== "zip-upload")
        throw new SourceStageError("stageConflict");
      settle(row, "uploaded", now);
      return this.records.save(row);
    });
  }

  bind(actor: string, claim: SourceStageClaim, digest: string, now: number) {
    return this.byStage(actor, claim.stage.id, (row) => {
      requireClaim(row, claim, now);
      if (row.state !== "acquiring" || !/^[a-f0-9]{64}$/.test(digest)) throw new SourceStageError("stageConflict");
      row.state = "writing";
      row.digest = digest;
      row.updatedAt = now;
      return this.records.save(row);
    });
  }

  complete(actor: string, claim: SourceStageClaim, source: CapturedPackageSource, bytes: number, now: number) {
    return this.byStage(actor, claim.stage.id, (row) => {
      requireClaim(row, claim, now);
      if (row.state !== "writing") throw new SourceStageError("stageConflict");
      completeStage(row, source, bytes, now);
      return this.records.save(row);
    });
  }

  fail(actor: string, claim: SourceStageClaim, failure: SourceStageFailure, now: number) {
    return this.byStage(actor, claim.stage.id, (row) => {
      if (row.token !== claim.token || !["uploading", "acquiring", "writing"].includes(row.state)) return;
      settle(row, "failed", now, failure);
      return this.writes.step(this.records.save(row), () => undefined);
    });
  }

  recover(actor: string, id: string, revision: number, source: CapturedPackageSource, bytes: number, now: number) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (!["writing", "failed"].includes(row.state)) throw new SourceStageError("stageConflict");
      requireExpired(row, now);
      completeStage(row, source, bytes, now);
      return this.records.save(row);
    });
  }

  recovery(actor: string, id: string, revision: number, now: number) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (!["uploading", "acquiring", "writing", "failed"].includes(row.state))
        throw new SourceStageError("stageConflict");
      requireExpired(row, now);
      if (row.state === "failed") return stageView(row);
      settle(row, "failed", now, "interrupted");
      return this.records.save(row);
    });
  }

  private change(actor: string, id: string, revision: number, now: number, state: TerminalState) {
    return this.byStage(actor, id, (row) => {
      expectRevision(row, revision);
      if (
        state === "cancelled" &&
        !["reserved", "uploading", "uploaded", "acquiring", "writing", "failed"].includes(row.state)
      )
        throw new SourceStageError("stageConflict");
      if (state === "removed" && row.state !== "removing") throw new SourceStageError("stageConflict");
      if (state === "removing" && ["removing", "removed"].includes(row.state)) return stageView(row);
      settle(row, state, now);
      if (state === "removed") row.reservedBytes = 0;
      return this.records.save(row);
    });
  }

  cancel(actor: string, id: string, revision: number, now: number) {
    return this.change(actor, id, revision, now, "cancelled");
  }

  removing(actor: string, id: string, revision: number, now: number) {
    return this.change(actor, id, revision, now, "removing");
  }

  removed(actor: string, id: string, revision: number, now: number) {
    return this.change(actor, id, revision, now, "removed");
  }
}
