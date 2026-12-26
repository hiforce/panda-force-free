import { activateRouteStyles } from "../startup/interface-styles.js";
import { listen } from "../core/view-life.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { closestElement, findElement, findElements, requireElement } from "../core/dom.js";
import { applyThemePreference } from "../core/theme.js";
import { localizeText, setOpaqueText } from "../i18n/index.js";
import {
  defaultSettingsPage,
  normalizeSettingsPage,
  settingsDefinition,
  settingsDestination,
  settingsProjection,
  settingsRedirect,
  settingsReturnDestination,
  settingsRoutePage,
  type SettingsPage,
} from "./navigation-model.js";
import { SettingsNavigation } from "./navigation-view.js";

interface SettingsView {
  show(host: HTMLElement): void;
  hide(): void;
}
interface Options {
  t: Translate;
  identity(): { id?: string; role?: string; username?: string; account?: string } | undefined;
  projectLabel(): string;
  openUsageSummary(): void;
  syncPermissionSettings(): void;
  mountPreferences(signal: AbortSignal): void;
  pageViews: Partial<Record<SettingsPage, SettingsView>>;
}

function renderPlaceholder(dialog: HTMLDialogElement, page: SettingsPage, t: Translate) {
  const definition = settingsDefinition(page);
  const description = requireElement("#settingsPlaceholderDescription", dialog);
  const rows = requireElement("#settingsPlaceholderRows", dialog);
  localizeText(requireElement("#settingsPlaceholderTitle", dialog), definition.title, undefined, t);
  description.hidden = true;
  setOpaqueText(description, "");
  rows.replaceChildren();
  for (const [label, value] of definition.rows ?? []) {
    const row = document.createElement("div");
    row.className = "settings-row settings-readonly-row";
    const copy = document.createElement("span");
    const strong = document.createElement("strong");
    const status = document.createElement("span");
    localizeText(strong, label, undefined, t);
    copy.append(strong);
    localizeText(status, value, undefined, t);
    row.append(copy, status);
    rows.append(row);
  }
}

class SettingsShell {
  private readonly dialog = requireElement("#settingsDialog");
  private readonly search = requireElement("#settingsSearch", this.dialog);
  private readonly media = matchMedia("(max-width:767px)");
  private readonly navigation: SettingsNavigation;
  private preferences?: AbortController;
  private mobile = this.media.matches;
  private revision = 0;

  constructor(private readonly options: Options) {
    this.navigation = new SettingsNavigation(this.dialog, options.t);
  }

  bind() {
    const close = () => this.close();
    const mobileBack = () => this.showNavigation();
    const clearSearch = () => {
      this.search.value = "";
      this.filterNavigation();
      this.search.focus();
    };
    requireElement("#closeSettingsNav", this.dialog).onclick = close;
    requireElement("#settingsMobileBack", this.dialog).onclick = mobileBack;
    for (const button of findElements(".settings-page .settings-mobile-back", this.dialog)) button.onclick = mobileBack;
    for (const button of findElements("[data-settings-page]", this.dialog))
      button.onclick = () => this.setPage(button.dataset.settingsPage);
    const theme = requireElement("#themeSelect", this.dialog);
    theme.onchange = () => applyThemePreference(theme.value);
    this.search.oninput = () => this.filterNavigation(this.search.value);
    requireElement("#clearSettingsSearch", this.dialog).onclick = clearSearch;
    this.search.onkeydown = (event) => {
      if (event.key === "Escape" && this.search.value) {
        event.preventDefault();
        clearSearch();
      }
    };
    this.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    this.dialog.addEventListener("click", (event) => {
      const button = closestElement("[data-preferences-jump],[data-preferences-result]", event.target);
      const section = button?.dataset.preferencesResult || button?.dataset.preferencesJump;
      if (!section) return;
      if (button?.dataset.preferencesResult) this.setPage();
      this.navigation.jump(section);
    });
    listen(window, "resize", () => this.syncResponsiveLayout());
    listen(window, "popstate", () => {
      const page = settingsRoutePage();
      if (page) this.show(page, { updateRoute: false });
      else this.hide();
    });
  }

  private afterPaint(work: () => void) {
    const revision = this.revision;
    requestAnimationFrame(() => {
      if (revision === this.revision && this.dialog.open) work();
    });
  }

  private showNavigation() {
    this.revision++;
    this.dialog.dataset.mobilePage = "false";
    this.afterPaint(() => this.search.focus());
  }

  private syncResponsiveLayout() {
    const mobile = this.media.matches;
    if (mobile === this.mobile) return;
    this.mobile = mobile;
    if (this.dialog.open) this.dialog.dataset.mobilePage = String(mobile);
  }

  filterNavigation(query = "") {
    const identity = this.options.identity();
    this.navigation.filter(query, identity?.role === "member", identity?.id === "installation");
  }

  private showPreferences(visible: SettingsPage) {
    this.preferences?.abort();
    this.preferences = undefined;
    if (visible === defaultSettingsPage) {
      this.preferences = new AbortController();
      this.options.mountPreferences(this.preferences.signal);
    }
  }

  setPage(page: string = defaultSettingsPage, { updateRoute = true } = {}) {
    this.revision++;
    const { t, pageViews } = this.options;
    const identity = this.options.identity();
    const { selected, preference, visible, content } = settingsProjection(
      page === "security" && identity?.id !== "installation" ? "general-settings" : page,
      identity?.role === "member",
      (key) => !!pageViews[key],
    );
    this.navigation.select(visible);
    for (const section of findElements("[data-settings-content]", this.dialog)) {
      section.hidden = section.dataset.settingsContent !== content;
    }
    if (content === "placeholder") renderPlaceholder(this.dialog, selected, t);
    this.showPreferences(visible);
    for (const [name, view] of Object.entries(pageViews)) {
      if (name === selected) view.show(requireElement(`[data-settings-view="${name}"]`, this.dialog));
      else view.hide();
    }
    setOpaqueText(
      requireElement("#settingsProductIdentity", this.dialog),
      identity?.username || identity?.account || t("settings.authenticatedPandaforceAccount"),
    );
    applyThemePreference();
    localizeText(requireElement("#settingsPageTitle", this.dialog), settingsDefinition(visible).title, undefined, t);
    findElement("#settingsContent", this.dialog)?.scrollTo({ top: 0 });
    if (this.dialog.open && this.media.matches) this.dialog.dataset.mobilePage = "true";
    const currentPage = settingsRoutePage();
    if (updateRoute && currentPage) {
      const search = selected === "memory-settings" && selected === currentPage ? location.search : "";
      history.replaceState(
        { ...history.state, pandaForceSettings: true },
        "",
        settingsDestination(selected) +
          search +
          (selected === "credentials" && currentPage === selected ? location.hash : ""),
      );
    }
    if (preference) this.afterPaint(() => this.navigation.jump(preference));
  }

  hide() {
    this.revision++;
    this.preferences?.abort();
    this.preferences = undefined;
    for (const view of Object.values(this.options.pageViews)) view.hide();
    if (this.dialog.open) this.dialog.close();
    document.body.classList.remove("settings-open");
  }

  close() {
    if (!settingsRoutePage()) return this.hide();
    const destination = settingsReturnDestination(history.state?.codexSettingsReturnPath);
    history.replaceState({ pandaForce: true }, "", destination);
    this.hide();
    dispatchEvent(new PopStateEvent("popstate"));
  }

  show(page: string = defaultSettingsPage, { updateRoute = true } = {}) {
    activateRouteStyles("settings");
    const redirect = settingsRedirect(page);
    if (redirect) {
      this.hide();
      history.replaceState({}, "", redirect);
      queueMicrotask(() => dispatchEvent(new PopStateEvent("popstate")));
      return;
    }
    if (page === "usage") return this.options.openUsageSummary();
    this.options.syncPermissionSettings();
    setOpaqueText(requireElement("#settingsProjectValue", this.dialog), this.options.projectLabel());
    this.search.value = "";
    this.filterNavigation();
    this.setPage(page, { updateRoute });
    this.mobile = this.media.matches;
    this.dialog.dataset.mobilePage = String(this.mobile && page !== defaultSettingsPage);
    if (!this.dialog.open) this.dialog.showModal();
    document.body.classList.add("settings-open");
    this.afterPaint(() => {
      const target = this.mobile ? this.search : findElement(".settings-nav-back", this.dialog);
      target?.focus();
    });
  }

  open(page: string = defaultSettingsPage, { route }: { route?: string } = {}) {
    if (page === "usage") return this.options.openUsageSummary();
    const selected = normalizeSettingsPage(page);
    const current = settingsRoutePage();
    const project =
      selected === "memory-settings" && route ? new URL(route, location.origin).searchParams.get("project") : null;
    const destination = settingsDestination(selected, project);
    if (!current) {
      history.pushState(
        { pandaForceSettings: true, codexSettingsReturnPath: location.pathname + location.search + location.hash },
        "",
        destination,
      );
    } else if (current !== selected || (route && destination !== location.pathname + location.search)) {
      history.replaceState({ ...history.state, pandaForceSettings: true }, "", destination);
    }
    this.show(selected, { updateRoute: false });
  }
}

export function createSettingsPanel(options: Options) {
  const shell = new SettingsShell(options);
  return {
    bind: () => shell.bind(),
    openSettings: shell.open.bind(shell),
    showSettings: shell.show.bind(shell),
    closeSettings: () => shell.close(),
    hideSettings: () => shell.hide(),
    setSettingsPage: shell.setPage.bind(shell),
    settingsRoutePage,
    filterSettingsNavigation: shell.filterNavigation.bind(shell),
  };
}
