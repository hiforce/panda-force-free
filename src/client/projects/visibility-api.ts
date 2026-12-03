import type { ProjectVisibility } from "../../shared/engine/types.js";
import { isRecord } from "../../shared/records.js";
import { requestJson } from "../core/http-json.js";

function isVisibilitySnapshot(value: unknown): boolean {
  return isRecord(value) && Number.isSafeInteger(value.revision) && isRecord(value.hiddenProjects);
}
export function readProjectVisibility() {
  return requestJson<ProjectVisibility>("/api/projects/visibility", {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    validate: isVisibilitySnapshot,
  });
}
export function writeProjectVisibility(project: string, hidden: boolean, expectedHiddenAt?: number) {
  return requestJson<ProjectVisibility>("/api/projects/visibility", {
    method: "POST",
    body: { project, hidden, expectedHiddenAt },
    validate: isVisibilitySnapshot,
  });
}
