import type { DataView } from "../../shared/data-view.js";
import type { EngineModel } from "../../shared/engine/types.js";
import type { StateReader } from "../contracts/ownership.js";
import type { SessionControlView } from "../contracts/session-workspace.js";

type SessionControlState = Pick<
  StateReader<"models">,
  "active" | "newSessionProjectId" | "selectedModel" | "models" | "modelLoadStatus" | "permissionMode"
>;

export function sessionControlSnapshot(
  state: SessionControlState,
  effort: string,
  modelLabel: (model: DataView<EngineModel>) => string,
  effortLabel: (effort: string) => string,
  permissions: SessionControlView["permissions"],
): SessionControlView {
  return {
    sessionId: state.active?.id || `new:${state.newSessionProjectId || "personal"}`,
    modelLoadStatus: state.modelLoadStatus,
    model: state.selectedModel,
    effort,
    permission: state.permissionMode,
    models: state.models.map((model) => ({
      id: model.model,
      label: modelLabel(model),
      defaultEffort: model.defaultReasoningEffort || "",
      efforts: (model.supportedReasoningEfforts || []).map((item) => ({
        id: item.reasoningEffort,
        label: effortLabel(item.reasoningEffort),
      })),
    })),
    permissions,
  };
}

export function renderEffortOptions(element: HTMLSelectElement, values: readonly string[], selected: string) {
  element.replaceChildren(...values.map((value) => new Option(value, value, false, value === selected)));
}
