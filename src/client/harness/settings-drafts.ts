import type { HarnessCatalog, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { changeRuntimeSelection } from "../../shared/harness/runtime-selection.js";

export interface RuntimeDraft {
  name: string;
  profileId: string;
  modelConnectorId?: string;
  model: string;
  effort: string;
  enabled: boolean;
  botEnabled: boolean;
  creationEnabled?: boolean;
  creationImageUnderstanding?: boolean;
  makeDefault: boolean;
}

export interface PendingRuntimeCreation {
  operationId: string;
  scope: string;
  draft: RuntimeDraft;
}

const newRuntime = Symbol("new runtime");
type Selection = string | typeof newRuntime | null;

export class RuntimeSettingsDrafts {
  preview?: HarnessRuntimeView;
  loading?: string;
  failed?: string;
  private readonly values = new Map<Exclude<Selection, null>, RuntimeDraft>();
  selection: Selection = null;

  create(frozenDraft?: RuntimeDraft) {
    this.selection = newRuntime;
    if (frozenDraft) this.values.set(newRuntime, { ...frozenDraft });
  }

  get creating() {
    return this.selection === newRuntime;
  }

  runtime(catalog: HarnessCatalog | null) {
    return typeof this.selection === "string" ? catalog?.runtimes.find(({ id }) => id === this.selection) : undefined;
  }

  edit(catalog: HarnessCatalog | null) {
    if (!catalog || this.selection === null) return;
    const runtime = this.runtime(catalog);
    if (typeof this.selection === "string" && !runtime) {
      this.selection = null;
      return;
    }
    let value = this.values.get(this.selection);
    if (!value) {
      value = {
        name: runtime?.name ?? "",
        profileId: runtime?.profileId ?? catalog.profiles[0]?.id ?? "",
        modelConnectorId: runtime?.modelConnectorId,
        model: runtime?.defaultModel ?? "",
        effort: runtime?.defaultEffort ?? "",
        enabled: runtime?.enabled ?? true,
        botEnabled: runtime?.botEnabled !== false,
        creationEnabled: runtime?.creationEnabled,
        creationImageUnderstanding: runtime?.creationImageUnderstanding,
        makeDefault: runtime?.isDefault ?? false,
      };
      this.values.set(this.selection, value);
    }
    return {
      runtime,
      value,
      preview: !runtime && this.preview?.profileId === value.profileId ? this.preview : undefined,
      loading: this.loading === value.profileId,
      failed: this.failed === value.profileId,
    };
  }

  changeModel(runtime: HarnessRuntimeView, draft: RuntimeDraft) {
    draft.effort = changeRuntimeSelection(
      { runtimeId: runtime.id, model: draft.model, effort: draft.effort },
      runtime,
      draft.model,
    ).effort;
  }

  committed(selection: Exclude<Selection, null>) {
    this.values.delete(selection);
    if (this.selection === selection) this.selection = null;
  }
}
