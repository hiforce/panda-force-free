import { readSkillParameters, skillParameters } from "./skill-parameters.js";
import { creationSkillEntries } from "./skill-entries.js";
import { CreationSkillBrowser } from "./skill-browser.js";
import { openCreationSkillDetails } from "./skill-details.js";
import { coverFailed } from "../templates/covers.js";
import {
  creationSkillKey as key,
  selectedCreationSkill,
  composerCreationSkill,
  type CreationSkillEntry,
} from "./skill-views.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import type { InstalledSkillPack } from "../../shared/skills/registry.js";
import type { SkillCapability } from "../../shared/skills/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { codexIcon } from "../core/codex-icons.js";
import { creationApi, selectedPacks } from "./api.js";
import { canonicalData } from "../../shared/read-model.js";

export class CreationSkills {
  private entries: CreationSkillEntry[] = [];
  private readonly browser: CreationSkillBrowser;
  private closeDetails: (() => void) | null = null;
  private failed = false;
  private loadingSelected = true;
  private selected: CreationSkillSelection[];
  private cursor: string | null = null;
  private loading = false;
  private readonly reads = new AbortController();
  private get live() {
    return !this.reads.signal.aborted;
  }
  private locked = false;
  constructor(
    private readonly host: HTMLElement,
    private readonly t: Translate,
    initial: readonly CreationSkillSelection[],
    private readonly capabilities: readonly SkillCapability[],
    private readonly changed: () => void,
    private readonly error: (value: unknown) => void,
    private readonly presentation: "form" | "composer" = "form",
  ) {
    this.selected = canonicalData(initial);
    host.addEventListener("error", coverFailed, true);
    this.browser = new CreationSkillBrowser(
      t,
      (button) => this.action(button),
      () => this.hideDetails(),
    );
    host.onclick = (event) => {
      const target = event.target as Element;
      if (target.closest("[data-skill-browser-open]") && !this.locked) {
        this.browser.show(target.closest<HTMLElement>("[data-skill-browser-open]")!);
        return;
      }
      const button = target.closest<HTMLButtonElement>("[data-skill-action]");
      if (button && !button.disabled) this.action(button);
    };
    const changedParameters = () => {
      readSkillParameters(this.host, this.selected, (value) => this.definition(value));
      this.changed();
    };
    host.oninput = changedParameters;
    host.onchange = changedParameters;
    this.render();
    void this.initialize();
  }
  private hideDetails() {
    this.closeDetails?.();
    this.closeDetails = null;
  }
  private action(button: HTMLButtonElement) {
    if (this.locked || !this.live) return;
    const index = Number(button.dataset.index),
      action = button.dataset.skillAction;
    if (action === "details") {
      const entry = this.entries.find((value) => key(value.reference) === button.dataset.skillKey);
      if (entry) {
        this.closeDetails?.();
        this.closeDetails = openCreationSkillDetails(this.t, entry, button);
      }
      return;
    }
    if (action === "more") {
      void this.load();
      return;
    }
    if (action === "add") {
      const entry = this.entries[index];
      if (!entry?.enabled || !entry.visible) return;
      const existing = this.selected.findIndex((value) => key(value) === key(entry.reference));
      if (existing >= 0) this.selected.splice(existing, 1);
      else {
        if (this.selected.length >= 64) return;
        this.selected = this.selected.filter(
          (value) =>
            key(value) !== key(entry.reference) &&
            (entry.definition.role !== "workflow" || this.definition(value)?.role !== "workflow"),
        );
        this.selected.push(structuredClone(entry.reference));
      }
    } else if (Number.isSafeInteger(index) && this.selected[index]) {
      if (action === "remove") this.selected.splice(index, 1);
      else {
        const next = index + (action === "up" ? -1 : 1);
        if (next >= 0 && next < this.selected.length)
          [this.selected[next], this.selected[index]] = [this.selected[index]!, this.selected[next]!];
      }
    }
    this.render();
    this.changed();
    if (!this.browser.open) focusSkillAction(this.host, index, action, this.selected.length, this.presentation);
  }
  private definition(value: CreationSkillSelection) {
    return this.entries.find((entry) => key(entry.reference) === key(value))?.definition;
  }
  private async initialize() {
    // Catalog discovery must not wait for recovered selections to resolve.
    const catalog = this.load();
    try {
      const packs = await selectedPacks(this.selected, this.reads.signal);
      if (!this.live) return;
      for (const pack of packs.values()) this.collect(pack);
      if (this.selected.some((value) => !this.definition(value))) this.error(new Error("Missing skill"));
      this.render();
    } catch (reason) {
      if (this.live) this.error(reason);
    }
    this.loadingSelected = false;
    if (this.live) this.render();
    await catalog;
  }
  private async load() {
    if (this.loading || !this.live) return;
    this.loading = true;
    this.failed = false;
    this.render();
    try {
      const page = await creationApi.skills(this.cursor || undefined, this.reads.signal);
      if (!this.live) return;
      for (const pack of page.packages) this.collect(pack);
      this.cursor = page.nextCursor;
    } catch {
      if (this.live) this.failed = true;
    } finally {
      this.loading = false;
      if (this.live) this.render();
    }
  }
  private collect(pack: InstalledSkillPack) {
    for (const entry of creationSkillEntries(pack, this.capabilities))
      if (!this.entries.some((existing) => key(existing.reference) === key(entry.reference))) this.entries.push(entry);
  }
  private render() {
    const restore = rememberSkillFocus(this.host);
    const t = this.t;
    setMessageHtml(
      this.host,
      this.presentation === "composer"
        ? this.selected
            .map((selection, index) =>
              composerCreationSkill(
                t,
                selection,
                index,
                this.entries.find((value) => key(value.reference) === key(selection)),
                this.loadingSelected,
              ),
            )
            .join("")
        : `<div class="creation-skill-list">${
            this.selected.length
              ? this.selected
                  .map((selection, index) => {
                    const entry = this.entries.find((value) => key(value.reference) === key(selection));
                    return selectedCreationSkill(
                      t,
                      selection,
                      index,
                      this.selected.length,
                      entry,
                      skillParameters(entry?.definition, selection, index),
                      this.loadingSelected,
                    );
                  })
                  .join("")
              : `<p class="creation-skill-empty">${codexIcon("sparkles")}<span>${e(t("creation.noSelectedSkills"))}</span></p>`
          }</div><button type="button" class="wb-button creation-skill-add" data-skill-browser-open>${codexIcon("plus")}<span>${e(t("creation.addSkill"))}</span>${codexIcon("arrowUpRight")}</button>`,
    );
    restore(this.locked);
    this.browser.update({
      entries: this.entries,
      selected: this.selected,
      loading: this.loading,
      failed: this.failed,
      more: Boolean(this.cursor),
    });
    if (this.locked)
      for (const node of this.host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
        "input,select,button",
      ))
        node.disabled = true;
  }
  setSelected(value: readonly CreationSkillSelection[], fresh = false) {
    if (fresh) this.browser.reset();
    this.selected = canonicalData(value);
    this.render();
  }
  browse(trigger: HTMLElement) {
    if (this.live && !this.locked) this.browser.show(trigger);
  }
  setLocked(value: boolean) {
    if (this.locked !== value) {
      this.locked = value;
      if (value) this.browser.close(false);
      this.render();
    }
  }
  read() {
    readSkillParameters(this.host, this.selected, (value) => this.definition(value));
    return structuredClone(this.selected);
  }
  close() {
    this.reads.abort();
    this.browser.dispose();
    this.hideDetails();
    this.host.removeEventListener("error", coverFailed, true);
    this.host.onclick = null;
    this.host.oninput = null;
    this.host.onchange = null;
  }
}

function rememberSkillFocus(host: HTMLElement) {
  const expanded = [...host.querySelectorAll<HTMLDetailsElement>("details[open]")].map(
    (node) => node.dataset.skillKey ?? "library",
  );
  const focused = host.contains(document.activeElement) ? (document.activeElement as HTMLInputElement) : null;
  const focusKey = focused?.dataset.skillParameter
    ? [focused.dataset.skillIndex, focused.dataset.skillParameter]
    : null;
  const selection =
    focused?.tagName === "INPUT" && focused.type === "text" ? [focused.selectionStart, focused.selectionEnd] : null;
  return (locked: boolean) => {
    for (const node of host.querySelectorAll<HTMLDetailsElement>("details"))
      node.open = expanded.includes(node.dataset.skillKey ?? "library");
    if (focusKey && !locked) {
      const next = [...host.querySelectorAll<HTMLInputElement>("[data-skill-parameter]")].find(
        (node) => node.dataset.skillIndex === focusKey[0] && node.dataset.skillParameter === focusKey[1],
      );
      next?.focus({ preventScroll: true });
      if (next?.tagName === "INPUT" && next.type === "text" && selection)
        next.setSelectionRange(selection[0] ?? 0, selection[1] ?? 0);
    }
  };
}

function focusSkillAction(
  host: HTMLElement,
  index: number,
  action: string | undefined,
  count: number,
  presentation: "form" | "composer",
) {
  const next = Math.max(0, Math.min(count - 1, index + (action === "up" ? -1 : action === "down" ? 1 : 0)));
  const focus =
    action === "add"
      ? host.querySelector<HTMLElement>(`[data-selected-skill] [data-skill-action="remove"][data-index="${count - 1}"]`)
      : host.querySelector<HTMLElement>(`[data-selected-skill] [data-skill-action="remove"][data-index="${next}"]`);

  (
    focus ||
    host.querySelector<HTMLElement>("[data-skill-browser-open]") ||
    (presentation === "composer"
      ? host
          .closest("form")
          ?.querySelector<HTMLElement>(
            '[data-composer-control="add"], [data-composer-skill-trigger], [data-creative-skill]',
          )
      : null)
  )?.focus({
    preventScroll: true,
  });
}
