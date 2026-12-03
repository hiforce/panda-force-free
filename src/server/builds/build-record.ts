import { createHash } from "node:crypto";
import type { BuildInput } from "../../shared/builds/contracts.js";
import type { BuildSourceRevision, SiteBuild, SiteBuildRequest } from "../../shared/builds/jobs.js";
import { buildProjectMetadata } from "../../shared/builds/project.js";
import type { ResourceBuildRequest } from "../../shared/builds/resources.js";
import { terminalBuildRun, type BuildRun, type BuildRunChanges } from "../../shared/builds/run.js";
import { buildThemeMetadata } from "../../shared/builds/theme.js";
import { SiteBuildError } from "./errors.js";

export const hashBuildInput = (input: BuildInput) => createHash("sha256").update(JSON.stringify(input)).digest("hex");

export function newSiteBuildRecord(
  request: SiteBuildRequest,
  input: BuildInput,
  sources: BuildSourceRevision[],
  sourceSnapshot?: SiteBuild["sourceSnapshot"],
  resource?: ResourceBuildRequest,
): SiteBuild {
  return {
    id: request.id,
    spaceId: request.spaceId,
    ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
    ...(sourceSnapshot ? { sourceSnapshot } : {}),
    engine: input.engine,
    preset: input.preset,
    ...(input.theme ? { theme: buildThemeMetadata(input.theme) } : {}),
    ...(input.project ? { project: buildProjectMetadata(input.project) } : {}),
    ...(resource
      ? {
          inputProtocol: 2 as const,
          nativeTheme: {
            ...request.nativeTheme!,
            source: resource.descriptor.theme.source,
            engineVersion: resource.descriptor.theme.engineVersion,
          },
        }
      : {}),
    site: input.site,
    sources,
    inputHash: resource?.digest ?? hashBuildInput(input),
    phase: "queued",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    error: null,
    connection: "ready",
    outputBytes: 0,
    fileCount: 0,
    artifactAvailable: false,
    image: null,
  };
}

const mutable = ["phase", "connection", "error", "image", "outputBytes", "fileCount", "artifactAvailable"];

export function updateBuildRunRecord<T extends BuildRun>(current: T, changes: BuildRunChanges, now = Date.now): T {
  const safe = Object.fromEntries(Object.entries(changes).filter(([key]) => mutable.includes(key)));
  if (terminalBuildRun(current) && changes.phase && changes.phase !== current.phase)
    throw new SiteBuildError("executorConflict", 409);
  return { ...current, ...safe, updatedAt: now() };
}
