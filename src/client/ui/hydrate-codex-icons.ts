import { codexIconSvg } from "../core/codex-icons.js";
import { findElements } from "../core/dom.js";
import { setMessageHtml } from "../i18n/index.js";

export function hydrateCodexIcons(root: ParentNode = document) {
  for (const node of findElements("[data-icon]", root)) setMessageHtml(node, codexIconSvg(node.dataset.icon));
}
