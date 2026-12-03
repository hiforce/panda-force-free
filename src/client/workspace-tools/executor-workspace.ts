import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
export function createExecutorWorkspace(t: Translate, page: { show(host: HTMLElement): void; hide(): void }) {
  let section: HTMLElement | null = null;
  return {
    show(root: HTMLElement) {
      if (section?.parentElement === root) return;
      section = document.createElement("section");
      section.className = "executor-workspace";
      setMessageHtml(
        section,
        `<header class="settings-page-heading executor-page-heading">
          <h1>${messageHtml("creation.mediaSettings", {}, t)}</h1>
          <button type="button" class="wb-button primary" data-executor-add disabled>
            ${codexIcon("plus")}${messageHtml("creation.mediaAddExecutor", {}, t)}
          </button>
        </header>
        <div data-executor-workspace-view></div>`,
      );
      root.replaceChildren(section);
      page.show(requireElement("[data-executor-workspace-view]", section));
    },
    hide() {
      page.hide();
      section = null;
    },
  };
}
