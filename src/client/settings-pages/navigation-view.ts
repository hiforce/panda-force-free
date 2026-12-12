import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { findElement, findElements, requireElement } from "../core/dom.js";
import { localizeText } from "../i18n/index.js";
import { canShowSettingsLink, isSettingsPage, settingsDefinition, type SettingsPage } from "./navigation-model.js";

const keywords: Partial<Record<SettingsPage, readonly MessageId[]>> = {
  "general-settings": [
    "common.theme",
    "common.language",
    "settings.languageRegion",
    "projects.memoryLanguage",
    "common.light",
    "common.dark",
    "common.permissions",
    "common.notifications",
    "common.keyboardShortcuts",
    "common.workingFolder",
  ],
  profile: ["common.pandaforceAccount", "common.accountAndSecurity"],
  storage: ["common.logRetention"],
};

export class SettingsNavigation {
  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly t: Translate,
  ) {}

  filter(query: string, member: boolean, installation = false) {
    const security = this.dialog.querySelector<HTMLElement>('[data-settings-page="security"]');
    if (security) security.dataset.settingsAvailable = String(installation);
    const normalized = query.trim().toLocaleLowerCase();
    const nav = requireElement("#settingsNavScroll", this.dialog);
    requireElement("#clearSettingsSearch", this.dialog).hidden = !normalized;
    let visible = this.filterGroup(nav, normalized, member);
    for (const group of findElements("details[data-settings-group]", nav)) {
      const count = this.filterGroup(group, normalized, member);
      group.hidden = count === 0;
      if (normalized && count) group.open = true;
      visible += count;
    }
    const hasPreferenceResults = this.renderPreferenceResults(normalized);
    if (hasPreferenceResults) {
      requireElement('#settingsNavScroll > [data-settings-page="general-settings"]', this.dialog).hidden = false;
    }
    requireElement("#settingsNavEmpty", this.dialog).hidden = visible > 0 || hasPreferenceResults;
  }

  private filterGroup(group: Element, query: string, member: boolean) {
    let count = 0;
    for (const button of findElements(":scope > [data-settings-page]", group)) {
      const page = button.dataset.settingsPage;
      const available = button.dataset.settingsAvailable !== "false" && canShowSettingsLink(page, member);
      button.hidden = !available || !this.matches(query, button.textContent, page);
      if (!button.hidden) count++;
    }
    return count;
  }

  private matches(query: string, caption: string | null, page: string | undefined) {
    if (!query) return true;
    if (!isSettingsPage(page)) return (caption ?? "").toLocaleLowerCase().includes(query);
    const terms = keywords[page] ?? [];
    const storageAliases = page === "storage" ? ["Logs", "Storage"] : [];
    return [
      caption,
      settingsDefinition(page).title,
      ...storageAliases,
      ...terms,
      ...terms.map((label) => this.t(label)),
    ]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query);
  }

  private renderPreferenceResults(query: string) {
    const results = requireElement("#settingsSearchResults", this.dialog);
    results.replaceChildren();
    if (query) {
      for (const section of findElements("[data-preference-section]", this.dialog)) {
        if (!section.dataset.preferenceSection || !section.textContent?.toLocaleLowerCase().includes(query)) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.preferencesResult = section.dataset.preferenceSection;
        const heading = findElement("h2", section);
        if (heading?.dataset.pfMessage) localizeText(button, heading.dataset.pfMessage, undefined, this.t);
        else button.textContent = heading?.textContent || "";
        results.append(button);
      }
    }
    results.hidden = !results.childElementCount;
    return !results.hidden;
  }

  select(page: SettingsPage) {
    for (const button of findElements("[data-settings-page]", this.dialog)) {
      button.classList.toggle("active", button.dataset.settingsPage === page);
      if (button.dataset.settingsPage === page) {
        const group = button.closest("details");
        if (group) group.open = true;
      }
    }
  }

  jump(section: string) {
    const target = findElement(`[data-preference-section="${CSS.escape(section)}"]`, this.dialog);
    if (!target) return;
    target.scrollIntoView({ block: "start" });
    findElement("h2", target)?.focus({ preventScroll: true });
    for (const button of findElements("[data-preferences-jump]", this.dialog)) {
      if (button.dataset.preferencesJump === section) button.setAttribute("aria-current", "location");
      else button.removeAttribute("aria-current");
    }
  }
}
