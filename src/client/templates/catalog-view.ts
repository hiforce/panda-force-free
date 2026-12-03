import type { ManagedTemplate } from "../../shared/templates/catalog.js";
import type { TemplateDomain } from "../../shared/templates/domain.js";
import type { TemplateSection } from "../../shared/templates/sections.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import { localizeAttribute, messageHtml, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";
import { presentationLabel } from "../i18n/presentation-labels.js";
import type { SkillWorkspaceActions } from "../skill-workspace/ports.js";
import { busyStatus } from "../ui/busy-indicator.js";
import { coverFailed } from "./covers.js";
import { managerCard, managerEmpty, managerFrame, templateState } from "./views.js";

export interface TemplateManagerScope {
  section?: TemplateSection;
  domain?: TemplateDomain;
  engine?: string;
  format?: string;
  collection?: string;
  title?: string;
  all?: boolean;
}

export type CatalogFilters = { search: string; type: string; state: string };

export const defaultCatalogFilters: CatalogFilters = { search: "", type: "", state: "all" };

const sectionLabels = {
  writing: "creative.skillTitleWriting",
  research: "creative.skillTitleResearch",
  slides: "creative.skillTitleSlides",
  image: "creative.skillTitleImage",
  web: "creative.skillTitleWeb",
  video: "creative.skillTitleVideo",
  site: "creative.skillTitleSite",
  channel: "creative.channelTemplates",
} as const;

export class TemplateCatalogView {
  constructor(
    private readonly t: Translate,
    readonly root: HTMLElement,
    readonly scope: TemplateManagerScope,
  ) {
    root.classList.add("template-manager");
    setMessageHtml(root, managerFrame(t, scope.domain));
    if (scope.domain === "skills") this.get('[data-template-action="drafts"]').hidden = true;
    if (scope.section) this.showSection(scope.section);
    if (scope.title) this.get("h1").textContent = scope.title;
  }

  private get<T extends HTMLElement>(selector: string) {
    return this.root.querySelector<T>(selector)!;
  }

  private showSection(section: TemplateSection) {
    const hint = this.root.querySelector(".resource-heading p");
    const hintKey =
      section === "site"
        ? "creative.siteThemeHint"
        : section === "channel"
          ? "creative.channelLayoutHint"
          : "creative.skillHint";
    if (hint) hint.textContent = this.t(hintKey);
    this.get("h1").textContent = this.t(sectionLabels[section]);
    this.get("[data-template-type]").hidden = true;
    for (const action of ["article", "article-drafts"])
      this.get(`[data-template-action="${action}"]`).hidden = section !== "writing";
    this.get('[data-template-action="drafts"]').hidden = !["site", "channel"].includes(section);
  }

  filters(value?: CatalogFilters): CatalogFilters {
    const search = this.get<HTMLInputElement>("[data-template-search]");
    const type = this.get<HTMLSelectElement>("[data-template-type]");
    const state = this.get<HTMLSelectElement>("[data-template-state]");
    if (value) {
      search.value = value.search;
      type.value = value.type;
      state.value = value.state;
    }
    return { search: search.value, type: type.value, state: state.value };
  }

  toggleFilters(button: HTMLElement) {
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(open));
    this.get("#skillsCatalogFilters").dataset.expanded = String(open);
  }

  notice(text: string, failed = false) {
    const node = this.get("[data-template-notice]");
    node.textContent = text;
    node.dataset.error = String(failed);
  }

  failure(message: string) {
    this.notice(message, true);
    if (this.scope.domain === "skills")
      setMessageHtml(
        this.get("[data-template-notice]"),
        `<span data-i18n-ignore>${escapeHtml(message)}</span><button type="button" class="wb-button" data-template-action="refresh">${messageHtml("common.retry", undefined, this.t)}</button>`,
      );
  }

  creationStatus(busy: boolean) {
    const button = this.get<HTMLButtonElement>('[data-template-action="article"]');
    button.disabled = busy;
    button.setAttribute("aria-busy", String(busy));
    this.get("[data-template-creation-notice]").textContent = busy ? this.t("plugins.working") : "";
  }

  progress(label?: "creation.loadingSkill" | "templates.updating") {
    const progress = this.root.querySelector<HTMLElement>("[data-template-progress]");
    if (!progress) return;
    progress.hidden = !label;
    progress.classList.toggle("busy-status-panel", !this.get("[data-template-grid]").hasChildNodes());
    setMessageHtml(progress, label ? busyStatus(this.t, label) : "");
  }

  controls(busy: boolean, cursor: string | null) {
    this.root.setAttribute("aria-busy", String(busy));
    for (const button of this.root.querySelectorAll<HTMLButtonElement>(
      '[data-template-action="more"],[data-template-action="refresh"]',
    ))
      button.disabled = busy;
    this.get("[data-template-action=more]").hidden = !cursor;
  }

  get grid() {
    return this.get("[data-template-grid]");
  }

  draw(entries: ManagedTemplate[], filtered: boolean, workspace: SkillWorkspaceActions | null) {
    setMessageHtml(
      this.grid,
      entries.length
        ? entries.map((item) => managerCard(this.t, item, workspace?.isPinned(item.key))).join("")
        : managerEmpty(this.t, filtered, this.scope.domain),
    );
  }

  count(shown: number, total: number) {
    const node = this.get("[data-template-total]");
    node.textContent = this.t(this.scope.domain === "publishing" ? "templates.resourceCount" : "templates.count", {
      shown,
      total,
    });
    node.hidden = !shown;
  }

  clear() {
    this.grid.replaceChildren();
    this.get("[data-template-total]").hidden = true;
  }

  localize(entries: ManagedTemplate[]) {
    const items = new Map(entries.map((item) => [item.key, item]));
    for (const card of this.root.querySelectorAll<HTMLButtonElement>(".template-card[data-template-key]")) {
      const item = items.get(card.dataset.templateKey!);
      if (item) localizeCard(this.t, card, item);
    }
  }

  syncPins(workspace: SkillWorkspaceActions) {
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-template-action="pin"]')) {
      const pinned = workspace.isPinned(button.dataset.skillsPinKey!);
      button.setAttribute("aria-pressed", String(pinned));
      button.disabled = !workspace.ready();
      localizeAttribute(
        button,
        "aria-label",
        pinned ? "skillWorkspace.unpin" : "skillWorkspace.pin",
        undefined,
        this.t,
      );
    }
  }
}

function localizeCard(t: Translate, card: HTMLElement, item: ManagedTemplate) {
  const label = presentationLabel(t, item.label);
  const state = templateState(t, item);
  setOpaqueText(card.querySelector("strong")!, label);
  setOpaqueText(card.querySelector(".template-card-description")!, presentationLabel(t, item.label, "description"));
  setOpaqueAttribute(card, "title", label);
  const status = card.querySelector(".template-state")!;
  const description = state + " · " + item.reference.version;
  setOpaqueAttribute(status, "aria-label", description);
  setOpaqueAttribute(status, "title", description);
  const exceptional = card.querySelector(".template-card-status");
  if (exceptional) setOpaqueText(exceptional, state);
}

type CatalogControls = {
  action(button: HTMLButtonElement, action: string): void;
  prepareEditor(event: Event): void;
  search(): void;
  filter(): void;
};

export function bindTemplateCatalogControls(root: HTMLElement, controls: CatalogControls) {
  const events = new AbortController();
  const options = { signal: events.signal };
  const menu = () => root.querySelector<HTMLDetailsElement>("[data-template-menu]");
  const closeMenu = () => {
    const current = menu();
    if (current) current.open = false;
  };
  document.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof Node && menu()?.contains(event.target)) return;
      closeMenu();
    },
    options,
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      const current = menu();
      if (!current?.open) return;
      current.open = false;
      current.querySelector("summary")?.focus();
      event.stopPropagation();
    },
    options,
  );
  root.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>("[data-template-action]");
      if (!button || button.disabled) return;
      closeMenu();
      if (button.dataset.templateAction) controls.action(button, button.dataset.templateAction);
    },
    options,
  );
  root.addEventListener(
    "input",
    (event) => {
      if (event.target instanceof Element && event.target.matches("[data-template-search]")) controls.search();
    },
    options,
  );
  root.addEventListener(
    "change",
    (event) => {
      if (event.target instanceof Element && event.target.matches("[data-template-type],[data-template-state]"))
        controls.filter();
    },
    options,
  );
  for (const event of ["pointerover", "pointerdown", "focusin"])
    root.addEventListener(event, controls.prepareEditor, options);
  root.addEventListener("error", coverFailed, { ...options, capture: true });
  return () => events.abort();
}
