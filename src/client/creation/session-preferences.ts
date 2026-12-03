import { isRecord } from "../../shared/records.js";
import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { RuntimeSelection } from "../../shared/engine/runtime-selection.js";
import type { HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { defaultRuntimeModel, runtimeModels } from "../../shared/harness/runtime-selection.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SessionControlView } from "../contracts/session-workspace.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { runtimeModelCatalog } from "../runtime-models/model-catalog.js";
import { CreationMediaControls, creationOutputPreference } from "./media-controls.js";
import type { CreationSessionState } from "./session-state.js";

interface SavedCreationPreferences extends Partial<RuntimeSelection> {
  explicitSelection?: true;
  inheritTask?: true;
  output?: CreationSessionState["output"];
  media?: CreationSessionState["media"];
  pending?: CreationSessionState["pending"] | null;
  updateTarget?: CreationSessionState["updateTarget"] | null;
}

function readPendingGoal(value: unknown): CreationSessionState["pendingGoal"] {
  if (!isRecord(value) || typeof value.id !== "string") return;
  const { action, effort, id, model, objective, runtimeId } = value;
  switch (action) {
    case "set":
    case "create":
      if (typeof objective !== "string" || !objective.trim()) return;
      return {
        id,
        action,
        objective,
        ...(typeof effort === "string" ? { effort } : {}),
        ...(typeof model === "string" ? { model } : {}),
        ...(typeof runtimeId === "string" ? { runtimeId } : {}),
      };
    case "pause":
    case "resume":
    case "clear":
      return { id, action };
  }
}

/** Runtime discovery belongs to the selected route. Saved user defaults and inherited task settings are distinct. */
export class CreationSessionPreferences {
  private readonly catalog;
  private readonly media: CreationMediaControls;
  private selection: RuntimeSelection = { runtimeId: "", model: "", effort: "" };
  private runtime?: HarnessRuntimeView;
  private explicitSelection = false;
  private runtimeFromTask = false;
  private generation = 0;
  private discovery?: Promise<void>;
  defaultRuntime?: Promise<string>;

  constructor(
    private readonly state: CreationSessionState,
    private readonly options: { t: Translate; identity: string; busy(): boolean; changed(): void },
  ) {
    this.catalog = runtimeModelCatalog(options.t, "creation");
    this.media = new CreationMediaControls(options.t, (output, choice) => {
      if (this.options.busy() || this.state.pending) return;
      this.state.output = output;
      this.state.media = choice;
      this.persist();
      this.render();
    });
  }

  get key() {
    return STORAGE_KEYS.creationSessionFor(this.options.identity, this.state.route?.key || "");
  }

  restore() {
    const cached = storage.getJson(this.key, null);
    const saved = isRecord(cached) ? (cached as SavedCreationPreferences) : {};
    this.selection = {
      runtimeId: typeof saved.runtimeId === "string" ? saved.runtimeId : "",
      model: typeof saved.model === "string" ? saved.model : "",
      effort: typeof saved.effort === "string" ? saved.effort : "",
    };
    this.runtime = undefined;
    this.explicitSelection = saved.explicitSelection === true;
    this.runtimeFromTask = Boolean(
      this.state.route?.id && !this.explicitSelection && (!this.selection.runtimeId || saved.inheritTask === true),
    );
    if (this.runtimeFromTask) this.selection = { runtimeId: "", model: "", effort: "" };
    this.state.output = creationOutputPreference(saved.output);
    this.state.media = saved.media;
    this.state.pending = saved.pending || undefined;
    this.state.updateTarget = saved.updateTarget || undefined;
    this.state.pendingGoal = readPendingGoal(storage.getJson(this.key + ":goal", null));
    this.defaultRuntime =
      !this.selection.runtimeId && !this.runtimeFromTask
        ? this.catalog
            .list()
            .then((catalog) => catalog.defaultRuntimeId)
            .catch(() => "")
        : undefined;
    if (!this.runtimeFromTask) this.discovery = this.discover();
    document.querySelector("#composer")?.before(this.media.root);
  }

  close() {
    this.generation++;
    this.discovery = undefined;
    this.media.close();
    this.media.root.remove();
  }

  persist() {
    storage.setJson(this.key, {
      ...this.selection,
      ...(this.explicitSelection ? { explicitSelection: true } : {}),
      ...(this.runtimeFromTask ? { inheritTask: true } : {}),
      output: this.state.output,
      media: this.state.media,
      pending: this.state.pending ?? null,
      updateTarget: this.state.updateTarget ?? null,
    } satisfies SavedCreationPreferences);
  }

  inherit(task: CreationTaskDetail) {
    if (this.explicitSelection) return;
    const runtimeId = task.runtimeId || "codex";
    if (this.runtimeFromTask) {
      const changed = this.selection.runtimeId !== runtimeId;
      this.selection = { runtimeId, model: task.model || "", effort: task.effort || "" };
      if (changed) {
        this.runtime = undefined;
        this.discovery = this.discover();
      }
      return;
    }
    if (this.selection.runtimeId !== runtimeId) return;
    if (!this.selection.model && task.model) this.selection.model = task.model;
    if (!this.selection.effort && task.effort && this.selection.model === task.model)
      this.selection.effort = task.effort;
  }

  controls(base: SessionControlView): SessionControlView {
    const { runtimeId } = this.selection;
    const models = this.runtime ? runtimeModels(this.runtime) : [];
    const model = this.selection.model || (this.runtime ? defaultRuntimeModel(this.runtime) : "");
    const effort = this.selection.effort || models.find((entry) => entry.id === model)?.defaultEffort || "";
    return {
      ...base,
      runtimeId,
      models,
      sessionId: this.state.route?.key || "",
      model,
      effort,
      ...(this.explicitSelection ? { requestedSelection: { ...this.selection } } : {}),
      permission: "documents",
      permissionOwner: "creation",
      hidePermissionSetting: true,
      settingsHint: "creation.nextRoundSettings",
      permissions: [],
    };
  }

  apply(selection: RuntimeSelection, runtime: HarnessRuntimeView) {
    if (runtime.id !== selection.runtimeId) throw new Error(this.options.t("harness.selectionError"));
    this.generation++;
    this.discovery = undefined;
    this.runtime = runtime;
    this.select(selection);
    this.render();
  }

  applyModel(model: string, effort: string) {
    const selected = this.runtime && runtimeModels(this.runtime).find((entry) => entry.id === model);
    if (!selected || (effort && !selected.efforts.some((entry) => entry.id === effort)))
      throw new Error(this.options.t("errors.couldNotLoadModels"));
    this.select({ ...this.selection, model, effort });
  }

  async nativeImageAvailable(runtimeId: string | undefined) {
    await this.discovery;
    return this.runtime?.id === runtimeId && this.runtime?.creationCapabilities?.nativeImage === true;
  }

  render() {
    this.media.show({
      output: this.state.output ?? this.state.task?.outputType,
      media: this.state.media ?? (this.state.output ? undefined : this.state.task?.media),
      nativeImage: this.runtime?.creationCapabilities?.nativeImageStatus ?? "unsupported",
      disabled: this.options.busy() || Boolean(this.state.pending),
    });
  }

  private select(selection: RuntimeSelection) {
    this.selection = { ...selection };
    this.explicitSelection = true;
    this.runtimeFromTask = false;
    this.persist();
    this.options.changed();
  }

  private async discover() {
    const generation = ++this.generation;
    try {
      const runtimeId = this.selection.runtimeId || (await this.defaultRuntime) || "";
      if (!runtimeId || generation !== this.generation) return;
      const runtime = await this.catalog.discover(runtimeId);
      if (generation !== this.generation || !this.state.route || runtime.id !== runtimeId) return;
      this.selection.runtimeId = runtimeId;
      this.runtime = runtime;
      this.render();
    } catch {
      // The settings dialog exposes catalog failures and retries.
    } finally {
      if (generation === this.generation) this.options.changed();
    }
  }
}
