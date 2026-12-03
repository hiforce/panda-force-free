import { creationUpdateGeneration, type CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { localizeText } from "../i18n/index.js";
import type { creationApiFor } from "./api.js";
import { CreationCards } from "./cards.js";
import { CreationSessionNavigation } from "./session-navigation.js";
import { CreationSessionOutput } from "./session-output.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import { CreationSessionPresenter } from "./session-presenter.js";
import { CreationSessionSections } from "./session-sections.js";
import type { CreationSessionState } from "./session-state.js";
import { creationCanUpdate } from "./state.js";

interface TimelinePorts {
  t: Translate;
  identity: string;
  dock: HTMLElement;
  navigate(path: string): void;
  projects(): { id: string; name: string; code?: string }[];
  bridge: Pick<CreationWorkspaceBridge, "render" | "preserve" | "openGoal" | "accepted" | "focusInput">;
  refresh(): Promise<void>;
  loadEarlier(): Promise<void>;
  useNextRound(): void;
  api(): ReturnType<typeof creationApiFor>;
}

/** Owns the DOM, task-card lifetime and round navigation for the active creation route. */
export class CreationSessionTimeline {
  private readonly status = document.createElement("div");
  private readonly presenter: CreationSessionPresenter;
  private readonly navigation: CreationSessionNavigation;
  private readonly output: CreationSessionOutput;
  private readonly sections: CreationSessionSections;
  private cards?: CreationCards;

  constructor(
    private readonly state: CreationSessionState,
    private readonly port: TimelinePorts,
  ) {
    const { t, identity, navigate, projects, bridge, dock } = port;
    this.status.className = "creation-session-status";
    this.presenter = new CreationSessionPresenter(bridge, this.status, t);
    this.output = new CreationSessionOutput(state, {
      t,
      identity,
      navigate,
      unavailable: () => localizeText(this.presenter.notice, "documents.unavailable", {}, t),
    });
    this.sections = new CreationSessionSections(state, {
      t,
      identity,
      projects,
      navigate,
      openRound: (id) => this.output.openRound(id),
      savedDocument: () => this.output.savedTask,
      openGoal: (draft) => bridge.openGoal(draft),
    });
    this.navigation = new CreationSessionNavigation(t, dock, {
      loadEarlier: () => void port.loadEarlier(),
      openDocument: () => this.output.openSelected(),
      useNextRound: () => port.useNextRound(),
    });
  }

  mount(root: HTMLElement) {
    root.replaceChildren(this.navigation.earlier, this.presenter.notice);
    this.presenter.resetNotice();
  }

  openTask(root: HTMLElement) {
    this.presenter.showReadPhase("loading");
    root.append(this.status);
    const { t, bridge, navigate } = this.port;
    const epoch = this.state.epoch;
    this.cards = new CreationCards(
      this.status,
      t,
      (task) => {
        if (epoch !== this.state.epoch || this.status.parentElement !== root) return;
        const route = this.state.route;
        if (task && route && task.id !== route.id) {
          bridge.accepted(route.key, `creation:${route.scope}:${task.id}`, "", []);
          navigate("/creation/" + encodeURIComponent(task.id) + "?creationScope=" + route.scope);
        } else void this.port.refresh();
      },
      () => this.output.openSelected(),
      () => {},
      this.port.api(),
      { brief: false, openAction: false, progressDetails: "stages", supplement: () => bridge.focusInput() },
    );
  }

  close() {
    this.navigation.hideEarlier();
    this.output.close();
    this.navigation.hideActions();
    this.navigation.showUpdate(false);
    this.cards?.dispose();
    this.cards = undefined;
    this.presenter.clear();
    this.sections.clear();
  }

  renderSections(host: HTMLElement) {
    this.sections.render(host);
  }

  renderActions() {
    const { route, task } = this.state;
    if (route) this.navigation.renderActions(route.id, task, this.output.savedTask?.artifact);
  }

  paintEarlier() {
    this.navigation.renderEarlier({
      hasMore: Boolean(this.state.conversation.nextCursor),
      reading: this.state.reading,
      loading: this.state.historyLoading,
      failed: this.state.historyFailed,
    });
  }

  renderUpdateNotice() {
    const { updateTarget: target, task, pending } = this.state;
    this.navigation.showUpdate(
      Boolean(
        target &&
        task &&
        !pending &&
        (!creationCanUpdate(task) || target.id !== task.id || target.generation !== creationUpdateGeneration(task)),
      ),
    );
  }

  accept(task: CreationTaskDetail) {
    this.sections.accept(task);
  }

  render(task: CreationTaskDetail, rounds: CreationTaskDetail[]) {
    this.presenter.render(task, rounds, this.cards);
  }

  renderRecovery(actions: Parameters<CreationSessionPresenter["renderRecovery"]>[0]) {
    this.presenter.renderRecovery(actions);
  }

  refreshing() {
    this.presenter.showReadPhase("refreshing");
  }

  readFailed(error: unknown) {
    this.presenter.showReadFailure(error, () => void this.port.refresh());
  }

  clearReadContents() {
    this.output.close();
    this.presenter.clear();
  }

  resetReadContents(root: HTMLElement, keepStatus: boolean) {
    if (keepStatus) {
      this.presenter.clear();
      root.replaceChildren(this.navigation.earlier, this.presenter.notice, this.status);
    } else {
      this.navigation.hideEarlier();
      root.replaceChildren(this.navigation.earlier, this.presenter.notice);
    }
  }
}
