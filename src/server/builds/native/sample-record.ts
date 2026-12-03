import type { NativeSampleBuild } from "../../../shared/builds/native-samples.js";
import { RESOURCE_FRAME_MAX } from "../../../shared/builds/resource-frame.js";
import { terminalBuildRun } from "../../../shared/builds/run.js";
import { SiteBuildError } from "../errors.js";
import type { NativeSampleReservation } from "./ports.js";

export interface NativeSampleRow {
  id: string;
  owner: string;
  signature: string;
  sampleKey: string;
  record: string;
  inputReady: number;
  terminal: number;
  reservedBytes: number;
  removed: number;
}
export function requireStoredSample(row: NativeSampleRow | null): NativeSampleRow {
  if (!row) throw new SiteBuildError("notFound", 404);
  return row;
}

export function sampleOwner(row: NativeSampleRow) {
  if (row.removed) throw new SiteBuildError("notFound", 404);
  return row.owner;
}

export function sampleArtifacts(rows: NativeSampleRow[]) {
  return rows.map(sampleRecord).filter((job) => job.artifactAvailable);
}

export function requireTerminalSample(job: NativeSampleBuild) {
  if (!terminalBuildRun(job)) throw new SiteBuildError("buildActive", 409);
}

export function sampleRecord(row: NativeSampleRow): NativeSampleBuild {
  const value = JSON.parse(row.record) as NativeSampleBuild;
  if (value.id !== row.id || value.key !== row.sampleKey || terminalBuildRun(value) !== !!row.terminal)
    throw new SiteBuildError("snapshotUnavailable", 503);
  return value;
}
export const sampleReservation = (row: NativeSampleRow): NativeSampleReservation => ({
  job: sampleRecord(row),
  ready: !!row.inputReady,
  reservedBytes: row.reservedBytes,
});

export function replayNativeSample(row: NativeSampleRow | null, actor: string, signature: string) {
  if (!row) return null;
  if (row.owner !== actor) throw new SiteBuildError("notFound", 404);
  if (row.signature !== signature) throw new SiteBuildError("idempotencyConflict", 409);
  return sampleReservation(row);
}

export interface NativeSampleCapacity {
  total: number;
  visible: number;
  active: number;
  used: number;
  owned: number;
}

export function requireNativeSampleCapacity(totals: NativeSampleCapacity) {
  if (totals.active >= 4) throw new SiteBuildError("busy", 429);
  if (
    totals.total >= 10000 ||
    totals.visible >= 1000 ||
    totals.used + RESOURCE_FRAME_MAX > 2 * 1024 ** 3 ||
    totals.owned + RESOURCE_FRAME_MAX > 512 * 1024 ** 2
  )
    throw new SiteBuildError("storageFull", 429);
}

export function acceptNativeSample(row: NativeSampleRow, inputHash: string, bytes: number, now: () => number) {
  const job = sampleRecord(row);
  if (job.inputHash !== inputHash || !Number.isSafeInteger(bytes) || bytes < 16 || bytes > RESOURCE_FRAME_MAX)
    throw new SiteBuildError("snapshotUnavailable", 503);
  if (row.terminal) return { job, write: false };
  if (job.phase === "cancelling")
    return { job: { ...job, phase: "cancelled" as const, updatedAt: now() }, write: true };
  return { job, write: true };
}
