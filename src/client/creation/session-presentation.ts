import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { CreationSessionDomain } from "../contracts/session-workspace.js";
import { CreationApiError } from "./api.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import type { CreationSessionPreferences } from "./session-preferences.js";
import type { CreationSessionTimeline } from "./session-timeline.js";
import type { CreationSessionState } from "./session-state.js";
import {
  readCreationSessionSnapshot,
  removeCreationActivitySnapshot,
  removeCreationSessionSnapshot,
} from "./session-snapshots.js";

/** Owns snapshot restoration, read-failure presentation, and rendering of committed or recoverable rounds. */
export class CreationSessionPresentation {
  constructor(
    private readonly state: CreationSessionState,
    private readonly options: {
      identity: string;
      preferences: CreationSessionPreferences;
      timeline: CreationSessionTimeline;
      bridge: CreationWorkspaceBridge;
      sending(): boolean;
      goalCommand(
        command: Parameters<CreationSessionDomain["goalCommand"]>[0],
      ): ReturnType<CreationSessionDomain["goalCommand"]>;
      dispatchPending(): Promise<void>;
    },
  ) {}

  readFailed(error: unknown) {
    this.options.timeline.readFailed(error);
    if (error instanceof CreationApiError && [401, 403, 404].includes(error.status)) {
      this.state.task = undefined;
      this.options.timeline.clearReadContents();
      this.state.previous.clear();
      this.state.discardConversationHistory();
      removeCreationSessionSnapshot(this.options.identity, this.state.route);
      removeCreationActivitySnapshot(this.options.identity);
      this.options.timeline.renderActions();
      this.options.bridge.clear();
      this.options.timeline.resetReadContents(document.querySelector<HTMLElement>("#conversation")!, false);
      this.options.bridge.changed();
    }
  }
  restoreSnapshot() {
    try {
      const snapshot = readCreationSessionSnapshot(this.options.identity, this.state.route);
      if (snapshot) {
        if (snapshot.kind === "conversation") this.state.conversation.restore(snapshot.conversation);
        this.present(snapshot.task, snapshot.rounds);
        if (snapshot.kind === "conversation") this.options.timeline.paintEarlier();
      }
      if (this.state.task && !this.state.pending) {
        this.options.timeline.refreshing();
      }
    } catch {
      removeCreationSessionSnapshot(this.options.identity, this.state.route);
      this.state.task = undefined;
      this.state.previous.clear();
      this.options.bridge.clear();
      this.options.timeline.resetReadContents(document.querySelector<HTMLElement>("#conversation")!, true);
    }
  }
  present(task: CreationTaskDetail, rounds: CreationTaskDetail[]) {
    const newlyCompleted =
      task.state === "succeeded" && (this.state.task?.id !== task.id || this.state.task?.state !== "succeeded");
    this.state.task = task;
    this.options.preferences.inherit(task);
    this.options.timeline.accept(task);
    this.renderPending();
    for (const round of rounds) this.state.previous.set(round.id, { task: round, at: Date.now() });
    this.options.timeline.render(task, rounds);
    if (newlyCompleted) window.dispatchEvent(new Event("panda-force:notifications-changed"));
    this.options.timeline.renderActions();
    this.options.bridge.changed();
  }

  renderPending() {
    this.options.timeline.renderUpdateNotice();
    this.options.preferences.render();
    const { epoch, task, pendingGoal, goalWriting, pending } = this.state;
    this.options.timeline.renderRecovery({
      task,
      sending: this.options.sending(),
      goal: pendingGoal ? { busy: goalWriting, retry: () => this.options.goalCommand(pendingGoal) } : undefined,
      submit: pending ? () => this.options.dispatchPending() : undefined,
      current: () => this.state.epoch === epoch,
      repaint: () => this.renderPending(),
    });
  }
}
