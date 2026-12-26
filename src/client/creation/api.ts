import type {
  CreationAvailability,
  CreationRequest,
  CreationTaskView,
  CreationTaskDetail,
} from "../../shared/creation/contracts.js";
import type { SkillRegistryPage } from "../../shared/skills/registry.js";
import { HttpJsonError, createJsonRequester } from "../core/http-json.js";

export class CreationApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super("Document creation request failed");
  }
}
function creationChanged() {
  window.dispatchEvent(new Event("panda-force:creation-changed"));
}

const requestCreation = createJsonRequester({
  method: "GET",
  cache: "no-store",
  timeoutMs: 15000,
  error: (status, payload) => new CreationApiError(status, payload),
  onWrite: creationChanged,
});

async function cancel(prefix: string, id: string) {
  try {
    return await requestCreation<{ task: CreationTaskView }>(prefix + "/cancel", { method: "POST", body: { id } });
  } catch (error) {
    const uncertain =
      error instanceof CreationApiError
        ? [408, 409, 429].includes(error.status) || error.status >= 500
        : error instanceof TypeError ||
          error instanceof HttpJsonError ||
          (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name));
    if (!uncertain) throw error;
    // A lost command response must not turn an already-stopped task into a false conflict.
    const latest = await requestCreation<{ task: CreationTaskView }>(
      prefix + "/detail?" + new URLSearchParams({ id, view: "progress" }),
    ).catch(() => {
      throw error;
    });
    if (
      latest.task.id !== id ||
      (!latest.task.cancelRequested && !["cancelled", "succeeded", "replied", "failed"].includes(latest.task.state))
    )
      throw error;
    creationChanged();
    return latest;
  }
}
export function creationApiFor(project = "") {
  const prefix = (project === "personal" ? "/api/personal" : "/api") + "/document-creations";
  return {
    clearHistory: (command: { id: string; taskId?: string; before?: number }) =>
      requestCreation<{ id: string; hidden: number }>(prefix + "/history/clear", { method: "POST", body: command }),
    options: (signal?: AbortSignal) => requestCreation<CreationAvailability>(prefix + "/options", { signal }),
    list: (project: string, signal?: AbortSignal) =>
      requestCreation<{ tasks: CreationTaskView[]; before: number }>(prefix + "?" + new URLSearchParams({ project }), {
        signal,
      }),
    rounds: (id: string, cursor?: string, signal?: AbortSignal) =>
      requestCreation<import("../../shared/creation/contracts.js").CreationConversationPage>(
        prefix + "/rounds?" + new URLSearchParams({ id, include: "details", ...(cursor ? { cursor } : {}) }),
        { signal },
      ),
    detail: (id: string, signal?: AbortSignal) =>
      requestCreation<{ task: CreationTaskDetail }>(prefix + "/detail?" + new URLSearchParams({ id }), { signal }),
    progress: (id: string, signal?: AbortSignal) =>
      requestCreation<{ task: CreationTaskDetail }>(
        prefix + "/detail?" + new URLSearchParams({ id, view: "progress" }),
        { signal },
      ),
    followUp: (taskId: string, id: string, prompt: string) =>
      requestCreation<{ task: CreationTaskView }>(prefix + "/follow-up", {
        method: "POST",
        body: { taskId, id, prompt },
      }),
    message: (taskId: string, body: Record<string, unknown>) =>
      requestCreation<{ task: CreationTaskView }>(prefix + "/message", { method: "POST", body: { taskId, ...body } }),
    submit: (body: CreationRequest) => requestCreation<{ task: CreationTaskView }>(prefix, { method: "POST", body }),
    cancel: (id: string) => cancel(prefix, id),
    goal: (taskId: string, command: import("../../shared/creation/contracts.js").CreationGoalCommand) =>
      requestCreation<{
        task: CreationTaskView;
        goal: import("../../shared/creation/contracts.js").CreationGoal | null;
      }>(prefix + "/goal", { method: "POST", body: { taskId, ...command } }),
    retry: (id: string, operationId: string) =>
      requestCreation<{ task: CreationTaskView }>(prefix + "/retry", { method: "POST", body: { id, operationId } }),
    answer: (id: string, answers: unknown) =>
      requestCreation<{ task: CreationTaskView }>(prefix + "/answer", { method: "POST", body: { id, answers } }),
    skill: (id: string, version: string) =>
      requestCreation<{ package: import("../../shared/skills/registry.js").InstalledSkillPack }>(
        "/api/skill-packs/detail?" + new URLSearchParams({ id, version }),
      ),
    skills: (cursor?: string, signal?: AbortSignal) =>
      requestCreation<SkillRegistryPage>(
        "/api/skill-packs?" + new URLSearchParams({ view: "available", limit: "50", ...(cursor ? { cursor } : {}) }),
        { signal },
      ),
  };
}
export const creationApi = creationApiFor();

type Pack = import("../../shared/skills/registry.js").InstalledSkillPack;
export async function selectedPacks(values: readonly { packageId: string; version: string }[], signal?: AbortSignal) {
  const found = new Map<string, Pack>();
  const refs = [...new Set(values.map((value) => JSON.stringify([value.packageId, value.version])))];
  for (let i = 0; i < refs.length; i += 8) {
    const query = new URLSearchParams();
    for (const key of refs.slice(i, i + 8)) query.append("pack", key);
    const { packages } = await requestCreation<{ packages: Pack[] }>("/api/skill-packs/detail?" + query, { signal });
    for (const pack of packages) found.set(JSON.stringify([pack.id, pack.version]), pack);
  }
  return found;
}
