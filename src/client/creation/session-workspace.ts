import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import { creationUpdateGeneration } from "../../shared/creation/contracts.js";
import type { RuntimeSelection } from "../../shared/engine/runtime-selection.js";
import type { HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type {
  CreationSessionDomain,
  SessionControlView,
  SessionWorkspaceView,
} from "../contracts/session-workspace.js";
import { creationActive } from "./activity.js";
import { CreationApiError, creationApiFor } from "./api.js";
import { CreationSessionCommands } from "./session-commands.js";
import { CreationSessionGoals } from "./session-goals.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import { CreationSessionLanding } from "./session-landing.js";
import { CreationSessionPreferences } from "./session-preferences.js";
import { creationWorkspaceView } from "./session-projection.js";
import { CreationSessionReader } from "./session-reader.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
import {
  readCreationSessionSnapshot,
  removeCreationActivitySnapshot,
  removeCreationSessionSnapshot,
  storeCreationSessionSnapshot,
} from "./session-snapshots.js";
import { CreationSessionState } from "./session-state.js";
import { CreationSessionTimeline } from "./session-timeline.js";
import { creationCanUpdate } from "./state.js";

export type { CreationWorkspaceBridge } from "./session-port.js";

/** Creation owns public task data; one shared composer, renderer, viewport and inspector own all interaction surfaces. */
export class CreationSessionWorkspace implements CreationSessionDomain {
  private readonly preferences: CreationSessionPreferences;
  private readonly state = new CreationSessionState();
  private readonly reader: CreationSessionReader;
  private readonly commands: CreationSessionCommands;
  private readonly goals: CreationSessionGoals;
  private readonly landing: CreationSessionLanding;
  private readonly timeline: CreationSessionTimeline;
  constructor(
    private readonly t: Translate,
    private readonly identity: string,
    navigate: (path: string) => void,
    private readonly projects: () => { id: string; name: string; code?: string }[],
    private readonly bridge: CreationWorkspaceBridge,
  ) {
    this.preferences = new CreationSessionPreferences(this.state, {
      t,
      identity,
      busy: () => this.running || this.sending,
      changed: () => this.bridge.changed(),
    });
    this.landing = new CreationSessionLanding(t, identity, bridge);
    this.timeline = new CreationSessionTimeline(this.state, {
      t,
      identity,
      dock: this.landing.dock,
      navigate,
      projects,
      bridge,
      api: () => this.api,
      refresh: () => this.refresh(),
      loadEarlier: () => this.reader.loadEarlier(),
      useNextRound: () => {
        this.preferences.setUpdateTarget();
        this.timeline.renderUpdateNotice();
        bridge.focusInput();
      },
    });
    this.reader = new CreationSessionReader(this.state, {
      api: () => this.api,
      present: (task, rounds) => this.present(task, rounds),
      cache: (task, rounds) =>
        storeCreationSessionSnapshot(this.identity, this.state.route, task, rounds, this.state.conversation.snapshot()),
      paintEarlier: () => this.timeline.paintEarlier(),
      failed: (error) => this.readFailed(error),
      hidden: () => document.hidden,
    });
    const commandPorts: import("./session-commands.js").CommandPorts = {
      t: this.t,
      api: () => this.api,
      controls: () => this.controls(),
      persist: () => this.preferences.persist(),
      preferenceKey: () => this.preferences.key,
      taskForSubmission: () => this.reader.taskForSubmission(),
      defaultRuntime: () => this.preferences.defaultRuntime,
      creationPreferences: (...args) => this.preferences.output.submission(...args),
      refresh: () => this.refresh(),
      renderPending: () => {
        this.renderPending();
        this.bridge.changed();
      },
      navigate,
      bridge: this.bridge,
    };
    this.commands = new CreationSessionCommands(this.state, commandPorts);
    this.goals = new CreationSessionGoals(this.state, commandPorts);
  }
  get key() {
    return this.state.route?.key || "";
  }
  get workspaceGeneration() {
    return this.state.epoch;
  }
  get running() {
    return Boolean(this.state.task && creationActive(this.state.task));
  }
  get canUpdate() {
    return creationCanUpdate(this.state.task);
  }
  get executorPicker() {
    return this.preferences.output.picker;
  }
  observeDraft(present: boolean) {
    this.preferences.output.observeSkills(this.bridge.selections());
    if (!this.state.route?.id || this.state.pending) return;
    if (present && !this.state.updateTarget && this.canUpdate && this.state.task) {
      this.preferences.setUpdateTarget({
        id: this.state.task.id,
        generation: creationUpdateGeneration(this.state.task),
      });
    } else if (!present && this.state.updateTarget) {
      this.preferences.setUpdateTarget();
      this.timeline.renderUpdateNotice();
    }
  }
  get sending() {
    return this.state.sending.has(this.key);
  }
  private get api() {
    return creationApiFor(this.state.route?.scope === "personal" ? "personal" : "");
  }
  /** The primary Creation menu explicitly starts a fresh composition, not a history restore. */
  startFresh() {
    const key = this.state.freshDraftKey();
    if (!key) return;
    this.bridge.resetDraft(key);
    this.landing.update();
    this.bridge.changed();
  }

  show() {
    const route = creationSessionRoute();
    if (!route) return;
    if (this.state.route?.key === route.key) {
      this.timeline.renderActions();
      this.landing.update();
      return;
    }
    const root = document.querySelector<HTMLElement>("#conversation")!;
    this.landing.parkComposer(root);
    this.hide();
    this.state.route = route;
    this.preferences.restore();
    this.timeline.renderUpdateNotice();
    this.bridge.clear();
    this.bridge.reset(!route.id);
    this.timeline.mount(root);
    if (!route.id) this.landing.mount(root);
    this.bridge.restoreDraft();
    if (!route.id) {
      if (!this.state.pending) this.commands.warmDestination();
      this.landing.show(route.key, this.preferences.key);
    } else {
      this.timeline.openTask(root);
      this.restoreSnapshot();
      void this.refresh();
    }
    if (this.state.pending || this.state.pendingGoal || !route.id) this.renderPending();
    else this.preferences.render();
    this.timeline.renderActions();
    this.bridge.changed();
  }
  hide() {
    this.preferences.close();
    if (this.state.route) this.bridge.reset();
    this.state.epoch++;
    this.state.discardConversationHistory();
    this.state.historyLoading = false;
    this.state.historyFailed = false;
    clearTimeout(this.state.timer);
    this.landing.hide();
    this.state.task = undefined;
    this.state.updateTarget = undefined;
    this.state.pendingGoal = undefined;
    this.state.goalWriting = false;
    this.state.route = null;
    this.state.reading = false;
    this.timeline.close();
    this.state.previous.clear();
  }
  update() {
    this.landing.update();
  }
  controls(): SessionControlView {
    return this.preferences.controls(this.bridge.controls());
  }
  applyRuntimeSelection(selection: RuntimeSelection, runtime: HarnessRuntimeView) {
    if (this.running && selection.runtimeId !== this.controls().runtimeId) throw new Error(this.t("harness.errorBusy"));
    this.preferences.apply(selection, runtime);
    this.reportSubmissionError();
  }
  applyModel(model: string, effort: string) {
    this.preferences.applyModel(model, effort);
    this.reportSubmissionError();
  }
  read(): SessionWorkspaceView {
    const { task, route } = this.state;
    return creationWorkspaceView({
      task,
      route,
      controls: this.controls(),
      project: task && this.projects().find((project) => project.id === task.projectId),
      t: this.t,
    });
  }
  renderSections(host: HTMLElement) {
    this.timeline.renderSections(host);
  }
  private readFailed(error: unknown) {
    this.timeline.readFailed(error);
    if (error instanceof CreationApiError && [401, 403, 404].includes(error.status)) {
      this.state.task = undefined;
      this.timeline.clearReadContents();
      this.state.previous.clear();
      this.state.discardConversationHistory();
      removeCreationSessionSnapshot(this.identity, this.state.route);
      removeCreationActivitySnapshot(this.identity);
      this.timeline.renderActions();
      this.bridge.clear();
      this.timeline.resetReadContents(document.querySelector<HTMLElement>("#conversation")!, false);
      this.bridge.changed();
    }
  }
  async refresh() {
    await this.reader.refresh();
  }
  private restoreSnapshot() {
    try {
      const snapshot = readCreationSessionSnapshot(this.identity, this.state.route);
      if (snapshot) {
        if (snapshot.kind === "conversation") this.state.conversation.restore(snapshot.conversation);
        this.present(snapshot.task, snapshot.rounds);
        if (snapshot.kind === "conversation") this.timeline.paintEarlier();
      }
      if (this.state.task && !this.state.pending) {
        this.timeline.refreshing();
      }
    } catch {
      removeCreationSessionSnapshot(this.identity, this.state.route);
      this.state.task = undefined;
      this.state.previous.clear();
      this.bridge.clear();
      this.timeline.resetReadContents(document.querySelector<HTMLElement>("#conversation")!, true);
    }
  }
  private present(task: CreationTaskDetail, rounds: CreationTaskDetail[]) {
    const newlyCompleted =
      task.state === "succeeded" && (this.state.task?.id !== task.id || this.state.task?.state !== "succeeded");
    this.state.task = task;
    this.preferences.inherit(task);
    this.timeline.accept(task);
    this.renderPending();
    for (const round of rounds) this.state.previous.set(round.id, { task: round, at: Date.now() });
    this.timeline.render(task, rounds);
    if (newlyCompleted) window.dispatchEvent(new Event("panda-force:notifications-changed"));
    this.timeline.renderActions();
    this.bridge.changed();
  }

  private renderPending() {
    this.timeline.renderUpdateNotice();
    this.preferences.render();
    const { epoch, task, pendingGoal, goalWriting, pending } = this.state;
    this.timeline.renderRecovery({
      task,
      sending: this.sending,
      goal: pendingGoal ? { busy: goalWriting, retry: () => this.goalCommand(pendingGoal) } : undefined,
      submit: pending ? () => this.commands.dispatchPending() : undefined,
      current: () => this.state.epoch === epoch,
      repaint: () => this.renderPending(),
    });
  }
  reportSubmissionError(message?: string) {
    this.preferences.output.reportSubmissionError(message);
  }

  async submit(input: Parameters<CreationSessionDomain["submit"]>[0]) {
    await this.commands.submit(input);
  }
  goal() {
    return this.goals.goal();
  }
  async goalCommand(command: Parameters<CreationSessionDomain["goalCommand"]>[0]) {
    return this.goals.goalCommand(command);
  }
  stop() {
    return this.commands.stop();
  }
}
