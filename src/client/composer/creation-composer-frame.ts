import type { Translate } from "../../shared/i18n/messages.js";
import { setMessageHtml } from "../i18n/index.js";
import { composerSkillButton } from "./composer-skill-button.js";
import { codexIcon } from "../core/codex-icons.js";
import { escapeHtml as e } from "../../shared/html.js";

const suggestions = {
  article: "projects.ideaArticle",
  plan: "projects.ideaPlan",
  notes: "projects.ideaNotes",
} as const;

export function refreshComposerFrame(root: HTMLElement, t: Translate) {
  const prompt = root.querySelector<HTMLTextAreaElement>("textarea")!;
  prompt.placeholder = t("gadget.briefPlaceholder");
  prompt.setAttribute("aria-label", t("creation.prompt"));
  root.querySelector("[data-gd-skill-label]")!.textContent = t("creation.addSkill");
  root.querySelector("[data-gd-start]")!.setAttribute("aria-label", t("common.sendMessage"));
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-gd-suggestion]")) {
    const kind = button.dataset.gdSuggestion as keyof typeof suggestions;
    setMessageHtml(button, `${e(t(suggestions[kind] ?? suggestions.notes))}${codexIcon("arrowUpRight")}`);
  }
}

/** The input belongs to the registered gadget, including while optional tools are downloading. */
export function composerFrame(t: Translate, prompt: string) {
  return `<form class="gadget-document-form message-composer message-composer-embedded"><div data-gd-selected class="creative-selected-skills"></div><textarea class="message-composer-input" id="gadgetDocumentPrompt" aria-label="${e(t("creation.prompt"))}" placeholder="${e(t("gadget.briefPlaceholder"))}" rows="5">${e(prompt)}</textarea><div class="gadget-document-suggestions" data-gd-suggestions hidden>${Object.entries(
    suggestions,
  )
    .map(
      ([key, label]) =>
        `<button type="button" data-gd-suggestion="${key}">${e(t(label))}${codexIcon("arrowUpRight")}</button>`,
    )
    .join(
      "",
    )}</div><footer class="message-composer-footer">${composerSkillButton(t, "data-gd-skills")}<button type="button" class="gadget-document-destination" data-gd-project aria-haspopup="menu" aria-expanded="false">${codexIcon("folderOpen")}<span data-gd-project-title></span>${codexIcon("chevronDown")}</button><div data-gd-project-menu class="gadget-document-destinations" hidden></div><button type="submit" class="gadget-document-send" data-gd-start aria-label="${e(t("common.sendMessage"))}">${codexIcon("arrowUp")}</button></footer><div class="gadget-document-status" data-gd-status hidden><p data-gd-notice role="status"></p><button type="button" data-gd-retry hidden>${e(t("gadget.retry"))}</button></div></form>`;
}
