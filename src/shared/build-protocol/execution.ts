import type { BuildEngine } from "./engines.js";

export interface BuildSite {
  title: string;
  url: string;
  basePath: string;
  locale: string;
}

export type BuildPhase = "queued" | "resolving" | "running" | "completed" | "failed";
export interface BuildExecution {
  id: string;
  inputHash: string;
  engine: BuildEngine;
  phase: BuildPhase;
  createdAt: number;
  updatedAt: number;
  image?: { reference: string; id: string; digest: string | null };
  error?: string;
}

/** Execution state is independent of the document space or template sample that requested it. */
export interface BuildRun {
  id: string;
  engine: BuildEngine;
  inputHash: string;
  phase: BuildExecution["phase"] | "collecting" | "cancelling" | "cancelled";
  createdAt: number;
  updatedAt: number;
  error: string | null;
  connection: "ready" | "retrying";
  outputBytes: number;
  fileCount: number;
  artifactAvailable: boolean;
  image: BuildExecution["image"] | null;
}
