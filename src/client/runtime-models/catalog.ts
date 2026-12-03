import type { DataView } from "../../shared/data-view.js";
import { supportedEffort } from "../../shared/engine/runtime-selection.js";
import type { EngineModel } from "../../shared/engine/types.js";

type ModelSelection = Pick<
  DataView<EngineModel>,
  "model" | "isDefault" | "defaultReasoningEffort" | "supportedReasoningEfforts"
>;

export function selectModelState(models: readonly ModelSelection[] | null | undefined, requestedModel?: string) {
  const catalog: readonly ModelSelection[] = Array.isArray(models) ? models : [];
  const selected = catalog.find((item) => item.model === requestedModel) ||
    catalog.find((item) => item.isDefault) ||
    catalog[0] || { model: "", defaultReasoningEffort: "", supportedReasoningEfforts: [] };
  const efforts = (selected.supportedReasoningEfforts || []).map((item) => item.reasoningEffort).filter(Boolean);
  const effort = supportedEffort(efforts, "", selected.defaultReasoningEffort || "");
  return { model: selected.model, effort, efforts };
}

type CatalogEntry = Omit<EngineModel, "id"> & { id?: string };

export function filterAppModels(models: unknown) {
  const entries: unknown[] = Array.isArray(models) ? models : [];
  return entries.filter(
    (model): model is CatalogEntry =>
      model !== null &&
      typeof model === "object" &&
      "model" in model &&
      typeof model.model === "string" &&
      model.model.trim().length > 0,
  );
}
