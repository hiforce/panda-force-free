import { randomBytes } from "node:crypto";
import { SearchError } from "../../../shared/search/contracts.js";
import type { StorageMode, StorageSession, StorageValue } from "../../../shared/storage/session.js";
import {
  emptyResourceSummary,
  includeRemovedResources,
  initialResourceCursor,
  readResourceSummary,
  recoverResourceScanPrevious,
  type ResourceScanRow,
} from "./resource-scan-values.js";
import { validResourceScan } from "./resource-scan-validation.js";

interface ScanReset {
  storage: string;
  epoch: number;
  now: number;
  cursor: string;
  previous: string | null;
  summary: string;
}

export interface ResourceScanRecoveryRecords {
  row(storage: string): StorageValue<ResourceScanRow | null>;
  removed(storage: string, start: number, end: number): StorageValue<number>;
  epochUsed(storage: string, epoch: number): StorageValue<boolean>;
  reset(reset: ScanReset): StorageValue<void>;
  remember(storage: string, marker: string): StorageValue<void>;
  carrySelection(storage: string, oldEpoch: number, newEpoch: number): StorageValue<void>;
}

export function createResourceScanRecovery<M extends StorageMode>(
  session: StorageSession<M>,
  records: ResourceScanRecoveryRecords,
  now: () => number,
) {
  function chooseEpoch(storage: string, old: number, preferred: number, remaining: number): StorageValue<number> {
    if (!remaining) throw new SearchError("configuration", 409);
    const epoch = preferred || randomBytes(6).readUIntBE(0, 6) + 1;
    return session.step(epoch === old || records.epochUsed(storage, epoch), (used) =>
      used ? chooseEpoch(storage, old, 0, remaining - 1) : epoch,
    );
  }

  function nextEpoch(storage: string, old: number) {
    const preferred = Number.isSafeInteger(old) && old > 0 && old < Number.MAX_SAFE_INTEGER - 1 ? old + 1 : 0;
    return session.run(() => chooseEpoch(storage, old, preferred, 8));
  }

  // The caller holds the scan transaction during both normal and automatic repair.
  function reset(row: ResourceScanRow, at: number) {
    const { storage, epoch: old } = row;
    return session.run(() =>
      session.step(nextEpoch(storage, old), (epoch) =>
        session.step(
          records.reset({
            storage,
            epoch,
            now: at,
            cursor: initialResourceCursor,
            previous: recoverResourceScanPrevious(row),
            summary: JSON.stringify(emptyResourceSummary()),
          }),
          () =>
            session.step(records.remember(storage, JSON.stringify({ at, reason: "invalid-derived-checkpoint" })), () =>
              session.step(records.carrySelection(storage, old, epoch), () => records.row(storage)),
            ),
        ),
      ),
    );
  }

  return {
    nextEpoch,
    reset,
    read(storage: string) {
      return session.run(() =>
        session.step(records.row(storage), (row) => {
          if (!row || validResourceScan(row)) return row;
          return session.transaction(() =>
            session.step(records.row(storage), (current) =>
              !current || validResourceScan(current) ? current : reset(current, now()),
            ),
          );
        }),
      );
    },
    summary(row: ResourceScanRow) {
      return session.run(() => {
        const summary = readResourceSummary(row.summary);
        if (row.startedAt === null) return summary;
        return session.step(
          records.removed(row.storage, row.startedAt, row.completedAt ?? Number.MAX_SAFE_INTEGER),
          (removed) => includeRemovedResources(summary, removed),
        );
      });
    },
  };
}
