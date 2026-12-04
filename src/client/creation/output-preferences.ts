import type {
  CreationOutputType,
  CreationSkillSelection,
  CreationTaskDetail,
} from "../../shared/creation/contracts.js";
import type { HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { CreationMediaControls, creationMediaKind, creationOutputPreference } from "./media-controls.js";
import { CreationSkillOutput } from "./skill-output.js";
import type { CreationSessionState } from "./session-state.js";

export class CreationOutputPreferences {
  private readonly media: CreationMediaControls;
  private readonly skills = new CreationSkillOutput(() => this.render());
  readonly picker = {
    available: () => !!this.state.route && !this.busy() && !this.state.pending,
    blocksSubmission: () => !this.state.pending && !this.state.updateTarget && this.media.submissionBlocked,
    open: (trigger: HTMLElement) => {
      if (this.picker.available()) this.media.open(trigger);
    },
  };

  constructor(
    private readonly state: CreationSessionState,
    t: Translate,
    private readonly busy: () => boolean,
    private readonly runtime: () => { view?: HarnessRuntimeView; discovery?: Promise<void> },
    persist: () => void,
    readinessChanged: () => void,
  ) {
    this.media = new CreationMediaControls(
      t,
      (output, choice, manual) => {
        if (this.busy() || this.state.pending) return;
        if (manual || this.output(this.state.task, this.skills.output) !== output) this.state.output = output;
        this.state.media = choice ?? null;
        persist();
        this.reportSubmissionError();
        this.render();
      },
      () => {
        if (this.state.route) readinessChanged();
      },
    );
  }

  mount() {
    this.skills.reset();
    const composer = document.getElementById("composer")!;
    composer.querySelector('[data-composer-control="add"]')!.after(this.media.root, this.media.trigger);
    composer.after(this.media.feedback);
  }

  close() {
    this.media.close();
    this.media.root.remove();
    this.media.trigger.remove();
    this.media.feedback.remove();
    this.skills.reset();
  }

  observeSkills(selections: readonly CreationSkillSelection[]) {
    if (this.state.route && !this.state.pending) void this.skills.read(selections);
  }

  reportSubmissionError(message?: string) {
    this.media.reportSubmissionError(message);
  }

  async submission(
    task: CreationTaskDetail | undefined,
    selections: readonly CreationSkillSelection[],
    runtimeId: string | undefined,
  ) {
    const output = this.state.output ?? this.output(task, await this.skills.read(selections));
    const kind = creationMediaKind(output);
    if (!kind) return { output, media: undefined };
    const preferred = this.mediaPreference(output, task);
    if (kind === "image" && preferred?.source !== "executor") await this.runtime().discovery;
    const media = await this.media.submission({
      output,
      media: preferred,
      nativeImage: this.runtime().view?.id === runtimeId ? this.nativeStatus() : "unsupported",
      disabled: false,
    });
    return { output, media };
  }

  render() {
    const output = this.output(this.state.task, this.skills.output);
    this.media.show({
      output,
      media: this.mediaPreference(output, this.state.task),
      nativeImage: this.nativeStatus(),
      disabled: this.busy() || Boolean(this.state.pending),
      reuseOutput: Boolean(this.state.pending || this.state.updateTarget),
    });
  }

  private output(task: CreationTaskDetail | undefined, suggested: CreationOutputType | undefined): CreationOutputType {
    return (
      this.state.output ?? suggested ?? creationOutputPreference(task?.outputType) ?? task?.artifact?.kind ?? "document"
    );
  }

  private mediaPreference(output: CreationOutputType, task: CreationTaskDetail | undefined) {
    const preference = this.state.media === undefined && !this.state.output ? task?.media : this.state.media;
    return preference && preference.kind === creationMediaKind(output) ? preference : undefined;
  }

  private nativeStatus() {
    const capabilities = this.runtime().view?.creationCapabilities;
    return capabilities?.nativeImageStatus ?? (capabilities?.nativeImage ? "available" : "unsupported");
  }
}
