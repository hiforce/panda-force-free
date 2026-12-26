import { reasoningLabel } from "./reasoning-label.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { runtimeModels } from "../../shared/harness/runtime-selection.js";
import { runtimeRequest } from "../runtime-access/request.js";

/** Catalog requests are independent of the active session and its model RPC interceptor. */
export type RuntimeModelCatalogScope = boolean | "bots" | "creation" | "project-memory";

// The creation picker and the default selection mount independently. Share only
// outstanding reads, never a settled result or a conversation catalog.
const creationReads = new WeakMap<Translate, Promise<HarnessCatalog>>();
export function invalidateCreationRead(t: Translate) {
  creationReads.delete(t);
}

export function runtimeModelCatalog(t: Translate, scope: RuntimeModelCatalogScope = false) {
  const api = runtimeRequest(t);
  const scopeParam = typeof scope === "string" ? `scope=${scope}` : scope ? "scope=conversation" : "";
  return {
    list() {
      const path = scopeParam ? `/api/model-catalog?${scopeParam}` : "/api/model-catalog";
      if (scope !== "creation") return api<HarnessCatalog>(path);
      const pending = creationReads.get(t);
      if (pending) return pending;
      const request = api<HarnessCatalog>(path).finally(() => {
        if (creationReads.get(t) === request) creationReads.delete(t);
      });
      creationReads.set(t, request);
      return request;
    },
    async discover(id: string) {
      return (
        await api<{ runtime: HarnessRuntimeView }>(
          `/api/model-catalog?runtimeId=${encodeURIComponent(id)}${scopeParam ? `&${scopeParam}` : ""}`,
        )
      ).runtime;
    },
    models: (runtime: HarnessRuntimeView) =>
      runtimeModels(runtime).map((model) => ({
        ...model,
        efforts: model.efforts.map((effort) => ({ ...effort, label: reasoningLabel(effort.id, t, effort.label) })),
      })),
  };
}
