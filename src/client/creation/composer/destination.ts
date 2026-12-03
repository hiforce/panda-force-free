import { createAnchoredMenu } from "../../ui/anchored-menu.js";
import { codexIcon } from "../../core/codex-icons.js";
import { setMessageHtml } from "../../i18n/index.js";
import { escapeHtml as e } from "../../../shared/html.js";
import type { Translate } from "../../../shared/i18n/messages.js";

export interface ComposerProject {
  id: string;
  title: string;
  description: string;
}

export function createComposerDestination(
  root: HTMLElement,
  translate: () => Translate,
  projects: () => ComposerProject[],
  project: () => string,
  locked: () => boolean,
  choose: (project: string) => void,
) {
  const menu = createAnchoredMenu();
  const trigger = () => root.querySelector<HTMLButtonElement>("[data-gd-project]")!;
  let list: HTMLElement;
  function show() {
    if (
      window.matchMedia("(pointer: coarse), (max-width: 767px)").matches &&
      document.activeElement instanceof HTMLElement
    )
      document.activeElement.blur();
    const button = trigger();
    if (button.getAttribute("aria-expanded") === "true") {
      menu.close(true);
      return;
    }
    const selected = project();
    const t = translate();
    const destinations = [{ id: "personal", title: t("creative.personal"), description: "" }, ...projects()];
    setMessageHtml(
      list,
      `<p>${e(t("gadget.saveTo"))}</p>${destinations.map((p) => `<button type="button" data-gd-destination="${e(p.id)}" aria-current="${p.id === selected}">${codexIcon("folderOpen")}<span><strong>${e(p.title)}</strong>${p.description ? `<small>${e(p.description)}</small>` : ""}</span>${p.id === selected ? codexIcon("check") : ""}</button>`).join("")}`,
    );
    list.onclick = (event) => {
      const item =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-gd-destination]") : null;
      if (!item || locked()) return;
      menu.close();
      if (item.dataset.gdDestination !== project()) choose(item.dataset.gdDestination!);
      trigger().focus();
    };
    menu.toggle(button, list);
  }
  return {
    mount() {
      list = root.querySelector<HTMLElement>("[data-gd-project-menu]")!;
      trigger().onclick = show;
    },
    update() {
      const scope = project();
      const t = translate();
      const title =
        scope === "personal"
          ? t("creative.personal")
          : projects().find((p) => p.id === scope)?.title || t("gadget.destinationMissing");
      const button = trigger();
      button.querySelector("[data-gd-project-title]")!.textContent = title;
      button.title = t("gadget.saveTo") + ": " + title;
      button.setAttribute("aria-label", button.title);
    },
    close: () => menu.close(),
    dispose: () => menu.dispose(),
  };
}
