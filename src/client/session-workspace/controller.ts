import { listen, onRelease, onVisible } from "../core/view-life.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import type {
  SessionInspectorTab,
  SessionWorkspaceOptions,
  SessionWorkspaceView,
} from "../contracts/session-workspace.js";
import { closestElement, requireElement } from "../core/dom.js";
import { createSessionWorkspaceView } from "./view.js";
import { SessionWorkspaceChrome } from "./chrome.js";
import {
  bindBackdropDismissal,
  SessionInspector,
  showSessionDialog,
  type SessionInspectorPreference,
} from "./inspector.js";
import { SessionWorkspaceOverview } from "./overview.js";
import { createSessionMemory, type SessionMemoryPage } from "./project-memory.js";
import { createSessionMemoryControl, sessionMemoryTarget } from "./memory-control.js";
import { createSessionToolsView } from "./tools-view.js";

const memoryPages: Partial<Record<string, SessionMemoryPage>> = {
  "memory-details": "details",
  "memory-settings": "settings",
  "memory-history": "history",
  "memory-legacy-save": "legacy-save",
  "memory-legacy-details": "legacy-details",
};

type WorkspaceContext = { view: SessionWorkspaceView; active: boolean; available: boolean };

/** Binds session commands to the currently projected workspace. */
class SessionWorkspaceController {
  private readonly surface;
  private readonly chrome;
  private readonly overview;
  private readonly memory;
  private readonly memoryControl;
  private readonly tools;
  private readonly inspector;
  private readonly dialogs: readonly HTMLDialogElement[];
  private activeId = "";
  private memoryOwner = "";

  constructor(private readonly options: SessionWorkspaceOptions) {
    const { t, i18n, read } = options;
    this.surface = createSessionWorkspaceView(t);
    this.chrome = new SessionWorkspaceChrome(this.surface, options);
    this.overview = new SessionWorkspaceOverview(t, i18n, read);
    this.memory = createSessionMemory(t);
    this.memoryControl = createSessionMemoryControl(requireElement("#sessionMemoryControl"), t);
    this.tools = createSessionToolsView({
      registry: options.registry,
      store: options.store,
      t,
      openDialog: showSessionDialog,
      readSessionId: () => read().id,
      toast: options.toast,
    });
    this.inspector = new SessionInspector(this.surface.inspector, this.surface.info, this.tools.back, () =>
      this.memoryControl.update(null),
    );
    this.dialogs = [
      requireElement("#sessionUsageDialog"),
      requireElement("#sessionToolsDialog"),
      requireElement("#sessionActionsDialog"),
    ];
  }

  get isOpen() {
    return this.inspector.open;
  }

  private context(): WorkspaceContext {
    const view = this.options.read();
    const active = this.options.isSessionPage() && Boolean(view.id);
    return { view, active, available: active && view.inspectorAvailable !== false };
  }

  private sync({ view, available }: WorkspaceContext) {
    this.memoryControl.update(...sessionMemoryTarget(view, this.inspector.sync(available)));
  }

  open(tab?: SessionInspectorTab, settings?: SessionInspectorPreference) {
    this.options.beforeOpen();
    const context = this.refresh();
    this.inspector.requestOpen(tab, settings);
    this.sync(context);
  }

  close(settings?: SessionInspectorPreference) {
    this.inspector.requestClose(settings);
    this.sync(this.context());
  }

  openUsage() {
    this.overview.renderUsageDialog(this.options.read());
    showSessionDialog(requireElement("#sessionUsageDialog"));
  }

  refresh() {
    const context = this.context();
    const { view, active, available } = context;
    const creation = active && view.contextKind === "creation";
    this.chrome.render(view, active, available, this.inspector.desktop);
    this.inspector.setToolsAvailable(!creation);
    const memoryOwner =
      available && !creation && view.project && !view.memoryPrivate ? JSON.stringify([view.id, view.project.id]) : "";
    if (this.memoryOwner !== memoryOwner) this.memory.close();
    this.memoryOwner = memoryOwner;
    if (view.id !== this.activeId || !active) {
      this.activeId = view.id;
      this.inspector.reset();
      for (const dialog of this.dialogs) if (dialog.open) dialog.close();
      this.tools.back();
    }
    if (active) {
      this.overview.render(view);
      this.tools.render(this.options.i18n.locale);
    } else this.overview.stopClock();
    this.sync(context);
    return context;
  }

  private activateTool(id: string) {
    if (id === "notes" || id === "checklist") this.open("tools");
    else if (!this.inspector.desktop) this.close();
    this.tools.activate(id);
  }

  private showMemory(page: SessionMemoryPage, trigger: HTMLElement) {
    const { view, available } = this.context();
    const id = page.startsWith("legacy-") ? view.id : harnessId(view.id);
    if (available && id && view.project && !view.memoryPrivate && view.contextKind !== "creation")
      this.memory.show(id, view.project.id, page, trigger, this.memoryControl.refresh);
  }

  private click(event: MouseEvent) {
    if (!this.owns(event.target)) return;
    const trigger = closestElement("[data-session-action]", event.target);
    const action = trigger?.dataset.sessionAction ?? "";
    switch (action) {
      case "open":
        this.open();
        break;
      case "close":
        this.close();
        break;
      case "overview":
      case "tools":
        this.inspector.select(action);
        break;
      case "back-tools":
        this.tools.back();
        break;
      case "customize":
        this.tools.manager();
        break;
      case "project":
        if (!this.inspector.desktop) this.close();
        this.options.associateProject();
        break;
      case "usage":
        this.openUsage();
        break;
      case "pending":
        if (!this.inspector.desktop) this.close();
        this.options.pendingAction();
        break;
      case "model":
      case "permissions":
        this.options.openSettings(action);
        break;
      default: {
        const page = memoryPages[action];
        if (page && trigger) this.showMemory(page, trigger);
      }
    }
    const tool = closestElement("[data-session-tool]", event.target)?.dataset.sessionTool;
    if (tool) this.activateTool(tool);
    closestElement("[data-session-dismiss]", event.target)?.closest("dialog")?.close();
    this.tools.click(event);
  }

  private owns(target: EventTarget | null) {
    return (
      target instanceof Node &&
      (this.surface.inspector.contains(target) ||
        this.surface.summary.contains(target) ||
        this.dialogs.some((dialog) => dialog.contains(target)))
    );
  }

  bind() {
    requireElement("#sessionWorkspaceSearch").onclick = this.options.search;
    requireElement("#sessionHeadingProject").onclick = this.options.associateProject;
    this.surface.info.onclick = () => (this.isOpen ? this.close() : this.open());
    this.surface.actions.onclick = () => {
      this.options.openSessionActions();
      showSessionDialog(requireElement("#sessionActionsDialog"));
    };
    for (const [id, kind] of [
      ["#modelButton", "model"],
      ["#modeButton", "permissions"],
    ] as const)
      requireElement(id).addEventListener(
        "click",
        (event) => {
          if (!this.options.isSessionPage() || !this.options.read().id) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          this.options.openSettings(kind);
        },
        true,
      );
    listen(document, "click", (event) => this.click(event));
    for (const key of ["change", "input", "submit"] as const)
      listen(document, key, (event) => {
        if (this.owns(event.target)) this.tools[key](event);
      });
    const refresh = () => this.refresh();
    this.inspector.bind(refresh);
    for (const dialog of this.dialogs) bindBackdropDismissal(dialog);
    onRelease(
      this.options.i18n.subscribe(() => {
        refresh();
        if (requireElement("#sessionToolsDialog").open) this.tools.manager();
      }),
    );
    onVisible(refresh, 3000, undefined, refresh);
    listen(window, "pagehide", () => this.overview.stopClock());
    listen(window, "pageshow", refresh);
    refresh();
  }
}

export function createSessionWorkspace(options: SessionWorkspaceOptions) {
  const workspace = new SessionWorkspaceController(options);
  return {
    bind: () => workspace.bind(),
    refresh: () => {
      workspace.refresh();
    },
    open: (tab?: SessionInspectorTab, settings?: SessionInspectorPreference) => workspace.open(tab, settings),
    close: (settings?: SessionInspectorPreference) => workspace.close(settings),
    openUsage: () => workspace.openUsage(),
    isOpen: () => workspace.isOpen,
    setOpen: (value: boolean, settings?: SessionInspectorPreference) =>
      value ? workspace.open(undefined, settings) : workspace.close(settings),
  };
}
