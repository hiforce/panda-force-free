import { messageAttributes } from "../i18n/index.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { creativeKindIcons } from "../../shared/creative/file-types.js";
import { projectCreationPath } from "../../shared/project-creation-route.js";

const projectCreationCategories = [
  ["all", "creative.all", "layout"],
  ["document", "creative.document", "file"],
  ["image", "creative.image", creativeKindIcons.image],
  ["slides", "creative.slides", creativeKindIcons.slides],
  ["web", "creative.web", creativeKindIcons.web],
] as const satisfies ReadonlyArray<readonly [string, MessageId, string]>;

export function projectCreationBody(t: Translate, scope: string, selected: string, actions: string, content: string) {
  const links = projectCreationCategories
    .map(
      ([kind, label, icon]) =>
        `<a data-creative-filter="${kind}" href="${projectCreationPath(scope, kind)}" ${kind === selected ? 'aria-current="page"' : ""} ${messageAttributes("aria-label", label, {}, t)} ${messageAttributes("data-tooltip", label, {}, t)}>${codexIcon(icon)}</a>`,
    )
    .join("");
  const legacyCategories = [
    ["video", "creative.video", ""],
    ["file", "creative.file", ""],
    ["trash", "creative.assetFileTrash", ""],
  ] as const;
  const options = [...projectCreationCategories, ...legacyCategories]
    .map(
      ([kind, label, icon]) =>
        `<option value="${kind}" data-route="${projectCreationPath(scope, kind)}" data-pf-message="${label}" ${kind === selected ? "selected" : ""} ${icon ? "" : `disabled data-legacy ${kind === selected ? "" : "hidden"}`}>${e(t(label))}</option>`,
    )
    .join("");
  return `<div class="project-creation-body">
    <aside class="project-creation-strip"><nav class="project-creation-categories works-category-nav" ${messageAttributes("aria-label", "creative.assetContentType", {}, t)}>${links}</nav></aside>
    <div class="project-creation-content">
      <div class="project-creation-tools"><div class="project-creation-picker">${codexIcon("layout")}<select id="projectCreationCategory" ${messageAttributes("aria-label", "creative.assetContentType", {}, t)}>${options}</select>${codexIcon("chevronDown")}</div>${actions}</div>
      ${content}
    </div>
  </div>`;
}
