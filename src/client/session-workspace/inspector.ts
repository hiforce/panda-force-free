import type { SessionInspectorTab } from "../contracts/session-workspace.js";
import { requireElement } from "../core/dom.js";

export type SessionInspectorPreference = { temporary?: boolean };

export function showSessionDialog(dialog: HTMLDialogElement) {
  if (dialog.open) return;
  dialog.showModal();
  dialog.querySelector("h2")?.focus({ preventScroll: true });
}

export function bindBackdropDismissal(dialog: HTMLDialogElement, shouldDismiss = () => true) {
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog || !shouldDismiss()) return;
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      dialog.close();
  });
}

/** Owns the native dialog, tab navigation and desktop disclosure preference. */
export class SessionInspector {
  private readonly viewport = matchMedia("(min-width:1081px)");
  private desktopOpen = false;
  private desktopPreference = false;
  private mobileOpen = false;
  private desiredOpen = false;
  private selectedTab: SessionInspectorTab = "overview";
  private toolsAvailable = true;

  constructor(
    readonly dialog: HTMLDialogElement,
    readonly trigger: HTMLButtonElement,
    private readonly onOverview: () => void,
    private readonly onDismiss: () => void,
  ) {}

  get desktop() {
    return this.viewport.matches;
  }

  get open() {
    return this.dialog.open;
  }

  reset() {
    this.desktopOpen = this.desktopPreference = this.mobileOpen = false;
  }

  setToolsAvailable(available: boolean) {
    this.toolsAvailable = available;
    requireElement("#sessionToolsTab").hidden = !available;
    if (!available && this.selectedTab !== "overview") this.select("overview");
  }

  select(tab: SessionInspectorTab, focus = false) {
    this.selectedTab = this.toolsAvailable ? tab : "overview";
    const overview = this.selectedTab === "overview";
    requireElement("#sessionOverview").hidden = !overview;
    requireElement("#sessionToolsView").hidden = overview;
    for (const [id, selected] of [
      ["#sessionOverviewTab", overview],
      ["#sessionToolsTab", !overview],
    ] as const) {
      const tabButton = requireElement(id);
      tabButton.setAttribute("aria-selected", String(selected));
      tabButton.tabIndex = selected ? 0 : -1;
      if (selected && focus) tabButton.focus();
    }
    if (overview) this.onOverview();
  }

  requestOpen(tab = this.selectedTab, { temporary = false }: SessionInspectorPreference = {}) {
    if (this.desktop) {
      this.desktopOpen = true;
      if (!temporary) this.desktopPreference = true;
    } else this.mobileOpen = true;
    this.select(tab);
  }

  requestClose({ temporary = false }: SessionInspectorPreference = {}) {
    if (this.desktop) {
      this.desktopOpen = false;
      if (!temporary) this.desktopPreference = false;
    } else this.mobileOpen = false;
  }

  sync(available: boolean) {
    const layout = document.body.classList;
    const utility = ["side-panel-open", "summary-panel-open", "files-workspace"].some((name) => layout.contains(name));
    const desktop = this.desktop;
    this.desiredOpen = available && !utility && (desktop ? this.desktopOpen : this.mobileOpen);
    if (this.open && (!this.desiredOpen || this.dialog.matches(":modal") === desktop)) this.dialog.close();
    if (this.desiredOpen && !this.open) this.show();
    this.publish();
    return this.desiredOpen;
  }

  bind(refresh: () => void) {
    this.viewport.addEventListener("change", () => {
      this.mobileOpen = false;
      if (this.desktop)
        this.desktopOpen = this.desktopPreference && !document.body.classList.contains("workbench-focus");
      refresh();
    });
    requireElement(".session-inspector-tabs").addEventListener("keydown", (event) => this.keydown(event));
    bindBackdropDismissal(this.dialog, () => !this.desktop);
    this.dialog.addEventListener("close", () => {
      if (this.open) return;
      if (this.desiredOpen) this.requestClose();
      this.desiredOpen = false;
      this.onDismiss();
      this.publish();
    });
  }

  private keydown(event: KeyboardEvent) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" || (event.key !== "End" && this.selectedTab === "tools") ? "overview" : "tools";
    this.select(next, true);
  }

  private show() {
    if (!this.desktop) {
      this.dialog.showModal();
      requireElement("#sessionInspectorTitle").focus({ preventScroll: true });
      return;
    }
    const focused = document.activeElement;
    this.dialog.show();
    if (focused instanceof HTMLElement && focused.isConnected && focused !== document.body)
      focused.focus({ preventScroll: true });
  }

  private publish() {
    document.body.classList.toggle("session-inspector-open", this.open && this.desktop);
    this.trigger.classList.toggle("active", this.open);
    this.trigger.setAttribute("aria-expanded", String(this.open));
  }
}
