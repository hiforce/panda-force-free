import { SearchError } from "../../../shared/search/contracts.js";
import type { StorageMode, StorageSession, StorageValue } from "../../../shared/storage/session.js";
import type { IndexResourceCursor, IndexResourceObservation } from "../resources/inventory.js";
import type { ResourceScanTicket } from "../resources/scan-contracts.js";
import { validScanObservationStatus, validStoredObservation } from "./resource-scan-validation.js";
import {
  readResourceSummary,
  resourceScanCursor,
  updateResourceSummary,
  type ResourceScanRow,
} from "./resource-scan-values.js";

export type StoredScanObservation = Omit<IndexResourceObservation, "missing"> & { missing: number };

export interface ResourceScanBatchRecords {
  read(storage: string): StorageValue<ResourceScanRow | null>;
  reset(row: ResourceScanRow, now: number): StorageValue<unknown>;
  observation(storage: string, epoch: number, name: string): StorageValue<StoredScanObservation | null>;
  record(storage: string, epoch: number, observation: IndexResourceObservation, now: number): StorageValue<void>;
  checkpoint(storage: string, checkpoint: ResourceScanCheckpoint): StorageValue<void>;
  prune(storage: string, olderThan: number): StorageValue<void>;
}

interface ResourceScanCheckpoint {
  state: "queued" | "ready" | "failed";
  nextAt: number;
  cursor: string;
  checkedAt: number;
  completedAt: number | null;
  attempts: number;
  failure: "unavailable" | null;
  summary: string;
}

export function validateResourceScanBatch(next: IndexResourceCursor, observations: IndexResourceObservation[]) {
  resourceScanCursor(JSON.stringify(next));
  if (
    observations.length > 16 ||
    new Set(observations.map((observation) => observation.name)).size !== observations.length ||
    observations.some(
      (observation) =>
        !/^[a-f0-9]{64}$/.test(observation.name) ||
        !validScanObservationStatus(observation.status) ||
        typeof observation.missing !== "boolean",
    )
  )
    throw new SearchError("configuration", 409);
}

export function createResourceScanBatch<M extends StorageMode>(
  session: StorageSession<M>,
  records: ResourceScanBatchRecords,
  now: () => number,
) {
  function prepare(row: ResourceScanRow, observations: IndexResourceObservation[]) {
    const summary = readResourceSummary(row.summary);
    const updates: IndexResourceObservation[] = [];
    let damaged = false;
    const staged = session.sequence(observations, (incoming) => {
      if (damaged) return;
      return session.step(records.observation(row.storage, row.epoch, incoming.name), (old) => {
        if (old && !validStoredObservation(old)) {
          damaged = true;
          return;
        }
        const updated =
          old?.status === "removed" ? { name: old.name, status: "removed" as const, missing: false } : incoming;
        if (old) updateResourceSummary(summary, { ...old, missing: !!old.missing }, -1);
        updateResourceSummary(summary, updated, 1);
        damaged =
          Object.values(summary).some((n) => n < 0) ||
          summary.protected + summary.retained + summary.removed > summary.checked ||
          summary.missing > summary.checked + summary.failed;
        if (damaged) return;
        if (summary.checked + summary.failed > 100000) throw new SearchError("limit", 409);
        updates.push(updated);
      });
    });
    return session.step(staged, () => (damaged ? null : { summary, updates }));
  }

  return function finish(
    ticket: ResourceScanTicket,
    next: IndexResourceCursor,
    observations: IndexResourceObservation[],
  ) {
    return session.transaction(() =>
      session.step(records.read(ticket.storage), (row) => {
        const at = now();
        if (
          !row ||
          row.epoch !== ticket.epoch ||
          row.token !== ticket.token ||
          row.leaseUntil <= at ||
          row.state !== "running"
        )
          return false;
        return session.step(prepare(row, observations), (plan) => {
          if (!plan) return session.step(records.reset(row, at), () => false);
          return session.step(
            session.sequence(plan.updates, (observation) => records.record(row.storage, row.epoch, observation, at)),
            () => {
              const complete = next.physical === null && next.allocations === null;
              const failed = complete && plan.summary.failed > 0;
              const checkpoint: ResourceScanCheckpoint = {
                state: complete ? (failed ? "failed" : "ready") : "queued",
                nextAt: at + (complete ? (failed ? 60000 : 300000) : 0),
                cursor: JSON.stringify(next),
                checkedAt: at,
                completedAt: complete ? at : null,
                attempts: failed ? Math.min(row.attempts + 1, 16) : 0,
                failure: failed ? "unavailable" : null,
                summary: JSON.stringify(plan.summary),
              };
              return session.step(records.checkpoint(row.storage, checkpoint), () =>
                session.step(records.prune(row.storage, row.epoch - 1), () => true),
              );
            },
          );
        });
      }),
    );
  };
}
