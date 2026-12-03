import type { HarnessCatalog, HarnessPingResult, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { runtimeCreationPath, type RuntimeCreationResult } from "../../shared/harness/runtime-creation.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { runtimeRequest } from "../runtime-access/request.js";
import type { PendingRuntimeCreation, RuntimeDraft } from "./settings-drafts.js";

const runtimes = "/api/harness-runtimes";
const runtimePath = (id: string) => `${runtimes}/${encodeURIComponent(id)}`;

export function harnessSettingsApi(t: Translate) {
  const request = runtimeRequest(t);
  return {
    catalog(signal: AbortSignal) {
      return request<HarnessCatalog>(
        runtimes,
        "GET",
        undefined,
        AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      );
    },
    ping(id: string, requestId: string) {
      return request<HarnessPingResult>(`${runtimePath(id)}/ping`, "POST", { requestId }, AbortSignal.timeout(180_000));
    },
    probe(runtime: HarnessRuntimeView) {
      return request<HarnessCatalog>(`${runtimePath(runtime.id)}/probe`, "POST", {});
    },
    remove(runtime: HarnessRuntimeView) {
      return request<HarnessCatalog>(runtimePath(runtime.id), "DELETE", { revision: runtime.revision });
    },
    create({ operationId, scope, draft }: PendingRuntimeCreation) {
      return request<RuntimeCreationResult>(
        runtimeCreationPath,
        "POST",
        { ...mutation(draft), operationId, scope },
        undefined,
        true,
      );
    },
    update(value: RuntimeDraft, runtime: HarnessRuntimeView) {
      return request<HarnessCatalog>(runtimePath(runtime.id), "PATCH", {
        ...mutation(value),
        revision: runtime.revision,
      });
    },
  };
}

function mutation(value: RuntimeDraft) {
  return {
    name: value.name,
    profileId: value.profileId,
    enabled: value.enabled,
    botEnabled: value.botEnabled,
    access: "administrators",
    defaultModel: value.model || null,
    defaultEffort: value.effort || null,
    makeDefault: value.makeDefault,
  };
}

export function definitelyRejectedRuntimeCreation(error: unknown) {
  return (
    error instanceof Error &&
    "harnessResponse" in error &&
    error.harnessResponse === true &&
    "status" in error &&
    "code" in error &&
    ((error.status === 400 && error.code === "invalidInput") || (error.status === 409 && error.code === "conflict"))
  );
}
