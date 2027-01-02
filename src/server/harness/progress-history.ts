import { recordProgress, type ActivityProgress, type ProgressRecord } from "../../ai-core/index.js";
import { randomUUID } from "node:crypto";
import type { HarnessRun, HarnessActivity, HarnessTimeline } from "../../shared/harness/contracts.js";
export type HarnessProgressEvent = ActivityProgress<HarnessActivity>;
export type HarnessProgressRecord = ProgressRecord;
export function recordHarnessProgress(
  run: HarnessRun,
  event: HarnessProgressEvent,
  previous: HarnessProgressRecord | undefined,
  lastSeq: number,
  now: number,
) {
  return recordProgress<HarnessTimeline>(run, event, previous, lastSeq, now, randomUUID);
}
