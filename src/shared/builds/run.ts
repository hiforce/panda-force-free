import type { BuildRun } from "../build-protocol/execution.js";
export type { BuildRun } from "../build-protocol/execution.js";

export const terminalBuildRun = (run: BuildRun) => ["completed", "failed", "cancelled"].includes(run.phase);

/** A monitor can update execution fields, never change the caller's ownership or frozen input identity. */
export type BuildRunChanges = Partial<
  Pick<BuildRun, "phase" | "connection" | "error" | "image" | "outputBytes" | "fileCount" | "artifactAvailable">
>;
