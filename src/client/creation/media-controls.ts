import type { CreationOutputType } from "../../shared/creation/contracts.js";
import type { CreationMediaChoice, CreationMediaKind } from "../../shared/creation/media-executors.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { localizeAttribute, localizeText, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";
import { executorEndpoint, type ExecutorCatalog } from "../executors/executor-catalog.js";
import { executorIcon } from "../executors/executor-brands.js";
import { createExecutorDialog } from "../executors/executor-dialog.js";
import { codexIcon } from "../core/codex-icons.js";
import { createCreationExecutorPicker, mediaExecutorBrand } from "./media-picker.js";

export const creationOutputLabels = {
  document: "creative.document",
  image: "creative.image",
  slides: "creative.slides",
  video: "creative.video",
  web: "creative.web",
} as const satisfies Record<CreationOutputType, MessageId>;

export function creationOutputPreference(value: unknown): CreationOutputType | undefined {
  return typeof value === "string" && Object.hasOwn(creationOutputLabels, value)
    ? (value as CreationOutputType)
    : undefined;
}

export function creationMediaKind(output?: CreationOutputType): CreationMediaKind | undefined {
  if (output === "image" || output === "slides") return "image";
  if (output === "video") return "video";
}

type Selection = {
  output?: CreationOutputType;
  media?: CreationMediaChoice;
  nativeImage: "available" | "unsupported" | "unverified";
  disabled: boolean;
  reuseOutput?: boolean;
};

function usesNative(selection: Selection) {
  return (
    creationMediaKind(selection.output) === "image" &&
    selection.nativeImage === "available" &&
    selection.media?.source !== "executor"
  );
}

export function resolveMedia(selection: Selection, catalog?: ExecutorCatalog) {
  const kind = creationMediaKind(selection.output);
  const preferred = selection.media?.kind === kind ? selection.media : undefined;
  const native = kind === "image" && selection.nativeImage === "available";
  const executors =
    catalog?.executors.filter(
      (item) => item.kind === kind && !item.credentialUnavailable && !item.versionUnavailable,
    ) ?? [];
  if (preferred) {
    if (preferred.source === "harness") return { choice: native ? preferred : undefined, unavailable: !native };
    const executor = executors.find((item) => item.id === preferred.executorId);
    return { choice: executor ? preferred : undefined, executor, unavailable: !!catalog && !executor };
  }
  if (native) return { choice: { kind: "image", source: "harness" } as const };
  const connected = executors.filter((item) => item.status === "connected");
  if (kind === "image" && connected.length === 1) {
    const executor = connected[0]!;
    return { choice: { kind, source: "executor", executorId: executor.id } as const, executor };
  }
  return {};
}

function needsMediaChoice(selection: Selection, result: ReturnType<typeof resolveMedia>) {
  const kind = creationMediaKind(selection.output);
  return !!kind && !result.choice && (kind === "image" || selection.media?.kind === kind);
}

function mediaNotice(
  selection: Selection,
  directory: { catalog?: ExecutorCatalog; loading?: Promise<void>; failed: boolean },
  result: ReturnType<typeof resolveMedia>,
): MessageId | undefined {
  if (selection.reuseOutput) return;
  if (result.unavailable) return "creation.mediaUnavailable";
  if (creationMediaKind(selection.output) !== "image" || result.choice) return;
  if (directory.loading) return;
  if (directory.failed) return "creation.mediaLoadFailed";
  if (directory.catalog?.configured === false) return "creation.mediaWorkerUnavailable";
  if (directory.catalog) return "creation.mediaRequired";
}

export class CreationMediaControls {
  readonly root = document.createElement("label");
  readonly trigger = document.createElement("button");
  readonly feedback = document.createElement("p");
  private readonly picker: ReturnType<typeof createCreationExecutorPicker>;
  private readonly editor: ReturnType<typeof createExecutorDialog>;
  private readonly api: ReturnType<typeof runtimeRequest>;
  private readonly directory: {
    catalog?: ExecutorCatalog;
    loading?: Promise<void>;
    failed: boolean;
    management: number;
  } = { failed: false, management: 0 };
  private selection: Selection = { nativeImage: "unsupported", disabled: false };
  private submissionError?: string;
  submissionBlocked = false;

  constructor(
    private readonly t: Translate,
    private readonly change: (
      output: CreationOutputType,
      media: CreationMediaChoice | undefined,
      manual?: boolean,
    ) => void,
    private readonly readinessChanged: () => void,
  ) {
    this.api = runtimeRequest(t);
    this.picker = createCreationExecutorPicker(t, {
      choose: (id) => this.choose(id),
      model: (id) => {
        const { choice } = resolveMedia(this.selection, this.directory.catalog);
        if (choice?.source === "executor") this.apply(choice.kind, { ...choice, model: id });
      },
      configure: (kind, trigger) => this.manage(kind, trigger),
      reload: () => void this.load(true),
    });
    this.editor = createExecutorDialog(t, async () => {
      await this.load(true);
      return this.directory.catalog;
    });
    this.root.className = "creation-output-control";
    this.trigger.type = "button";
    this.trigger.className = "composer-setting-button creation-media-trigger";
    this.trigger.dataset.mediaTrigger = "";
    this.trigger.setAttribute("aria-haspopup", "dialog");
    this.feedback.id = "creationComposerFeedback";
    this.feedback.className = "creation-composer-feedback";
    this.feedback.dataset.mediaMessage = "";
    this.feedback.setAttribute("role", "status");
    setMessageHtml(
      this.root,
      `<select class="creation-output-select" data-creation-output></select>${codexIcon("chevronDown")}`,
    );
    setMessageHtml(
      this.trigger,
      '<span data-media-mark aria-hidden="true"></span><span id="creationMediaName" data-media-name></span>',
    );
    this.trigger.setAttribute("aria-labelledby", "creationMediaName");
    const output = this.root.querySelector("select")!;
    localizeAttribute(output, "aria-label", "creation.mediaOutput", undefined, t);
    for (const [value, label] of Object.entries(creationOutputLabels)) {
      const option = document.createElement("option");
      option.value = value;
      localizeText(option, label, undefined, t);
      output.append(option);
    }
    output.onchange = () => {
      const selected = creationOutputPreference(output.value);
      if (selected)
        this.change(
          selected,
          this.selection.media?.kind === creationMediaKind(selected) ? this.selection.media : undefined,
          true,
        );
    };
    this.trigger.onclick = () => this.open(this.trigger);
  }

  private load(refresh = false) {
    if (this.directory.loading) return this.directory.loading;
    if (this.directory.catalog && !refresh) return;
    this.directory.loading = this.api<ExecutorCatalog>(executorEndpoint)
      .then(
        (catalog) => {
          this.directory.catalog = catalog;
          this.directory.failed = false;
        },
        () => {
          this.directory.failed = true;
        },
      )
      .finally(() => {
        this.directory.loading = undefined;
        this.render();
      });
    return this.directory.loading;
  }

  show(selection: Selection) {
    const kind = creationMediaKind(selection.output);
    if (selection.output !== this.selection.output || selection.nativeImage !== this.selection.nativeImage)
      this.submissionError = undefined;
    if (creationMediaKind(this.selection.output) !== kind || (selection.disabled && !this.selection.disabled))
      this.directory.management++;
    this.selection = selection;
    if (selection.disabled) this.picker.close(false);
    if (kind && !usesNative(selection) && !this.directory.failed) void this.load();
    this.render();
  }

  open(trigger: HTMLElement) {
    if (this.selection.disabled) return;
    this.picker.show(trigger);
    void this.load(true);
    this.render();
  }

  async submission(selection: Selection) {
    if (!creationMediaKind(selection.output)) return;
    if (!usesNative(selection)) await this.load(this.directory.failed);
    const result = resolveMedia(selection, this.directory.catalog);
    if (needsMediaChoice(selection, result))
      throw new Error(this.t(mediaNotice(selection, this.directory, result) ?? "creation.mediaRequired"));
    return result.choice;
  }

  reportSubmissionError(message?: string) {
    this.submissionError = message;
    this.renderFeedback();
  }

  private renderFeedback(
    status = mediaNotice(this.selection, this.directory, resolveMedia(this.selection, this.directory.catalog)),
  ) {
    if (status && !this.submissionError) {
      localizeText(this.feedback, status, undefined, this.t);
      this.trigger.setAttribute("aria-describedby", this.feedback.id);
    } else {
      setOpaqueText(this.feedback, this.submissionError);
      this.trigger.removeAttribute("aria-describedby");
    }
  }

  private render() {
    const { catalog, loading, failed } = this.directory;
    const { output, disabled, nativeImage } = this.selection;
    const kind = creationMediaKind(output);
    const result = resolveMedia(this.selection, catalog);
    const { choice, executor } = result;
    const field = this.root.querySelector("select")!;
    field.value = output ?? "document";
    field.disabled = disabled;
    const trigger = this.trigger;
    trigger.hidden = !kind;
    trigger.disabled = disabled;
    const mark = trigger.querySelector("[data-media-mark]")!;
    const icon = executor
      ? executorIcon(mediaExecutorBrand(executor, catalog))
      : choice
        ? executorIcon("harness")
        : codexIcon("sparkles");
    if (mark.innerHTML !== icon) setMessageHtml(mark, icon);
    const name = trigger.querySelector("[data-media-name]")!;
    if (executor) {
      setOpaqueText(name, executor.name);
      setOpaqueAttribute(trigger, "title", executor.name);
    } else {
      const label = choice
        ? "creation.mediaNativeLabel"
        : kind === "video"
          ? "creation.mediaVideoLabel"
          : "creation.mediaSelectExecutor";
      localizeText(name, label, undefined, this.t);
      localizeAttribute(trigger, "title", label, undefined, this.t);
    }
    const status = mediaNotice(this.selection, this.directory, result);
    const blocked = !this.selection.reuseOutput && needsMediaChoice(this.selection, result);
    trigger.toggleAttribute("data-media-required", blocked && !!status);
    this.renderFeedback(status);
    this.picker.update({
      catalog,
      loading: !!loading,
      failed,
      kind,
      native: nativeImage === "available",
      selected: choice,
      explicit: Boolean(this.selection.media && this.selection.media.kind === kind),
    });
    if (this.submissionBlocked !== blocked) {
      this.submissionBlocked = blocked;
      this.readinessChanged();
    }
  }

  private apply(kind: CreationMediaKind, media: CreationMediaChoice | undefined) {
    const output = this.selection.output;
    this.change(output && creationMediaKind(output) === kind ? output : kind, media);
  }

  private choose(id: string) {
    if (this.selection.disabled) return;
    const kind = creationMediaKind(this.selection.output);
    if (!id && kind) {
      this.apply(kind, undefined);
      return;
    }
    if (id === "harness") {
      this.apply("image", { kind: "image", source: "harness" });
      return;
    }
    const executor = this.directory.catalog?.executors.find(
      (item) => item.id === id && !item.credentialUnavailable && !item.versionUnavailable,
    );
    if (executor && (executor.kind === "image" || executor.kind === "video"))
      this.apply(executor.kind, { kind: executor.kind, source: "executor", executorId: id });
  }

  private manage(kind: CreationMediaKind, trigger: HTMLElement) {
    const catalog = this.directory.catalog;
    if (!catalog || this.selection.disabled) return;
    const management = ++this.directory.management;
    this.editor.open(trigger, {
      catalog,
      kind,
      saved: async (saved, signal) => {
        await this.load(true);
        if (
          !signal.aborted &&
          management === this.directory.management &&
          trigger.isConnected &&
          !this.selection.disabled
        )
          this.apply(kind, {
            kind,
            source: "executor",
            executorId: saved.id,
            ...(saved.model ? { model: saved.model } : {}),
          });
      },
    });
  }

  close() {
    this.directory.management++;
    this.submissionError = undefined;
    this.picker.close(false);
    this.editor.close();
  }
}
