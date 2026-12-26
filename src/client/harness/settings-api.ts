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
    preview(profileId: string, signal: AbortSignal) {
      return request<HarnessRuntimeView>(
        "/api/harness-runtimes/operations/preview",
        "POST",
        { profileId },
        AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      );
    },
    probe(runtime: HarnessRuntimeView, signal?: AbortSignal) {
      return request<HarnessCatalog>(`${runtimePath(runtime.id)}/probe`, "POST", {}, signal);
    },
    setEnabled(runtime: HarnessRuntimeView, enabled: boolean) {
      return request<HarnessCatalog>(`${runtimePath(runtime.id)}/enabled`, "PATCH", {
        revision: runtime.revision,
        enabled,
      });
    },
    remove(runtime: HarnessRuntimeView) {
      return request<HarnessCatalog>(runtimePath(runtime.id), "DELETE", { revision: runtime.revision });
    },
    create({ operationId, scope, draft }: PendingRuntimeCreation) {
      return request<RuntimeCreationResult>(
        runtimeCreationPath,
        "POST",
        { ...mutation(draft), operationId, scope },
        AbortSignal.timeout(215_000),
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
    ...(value.modelConnectorId ? { modelConnectorId: value.modelConnectorId } : {}),
    enabled: value.enabled,
    botEnabled: value.botEnabled,
    ...(value.creationEnabled === undefined ? {} : { creationEnabled: value.creationEnabled }),
    ...(value.creationImageUnderstanding === undefined
      ? {}
      : { creationImageUnderstanding: value.creationImageUnderstanding }),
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
    ((error.status === 400 && error.code === "invalidInput") ||
      (error.status === 409 && (error.code === "conflict" || error.code === "capabilityUnavailable")))
  );
}
