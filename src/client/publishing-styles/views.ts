import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { errorText } from "../i18n/index.js";
import { PluginApiError } from "../plugins/api.js";
import { renderNoticeBanner } from "../ui/notice-banner.js";
import { presentationLabel } from "../i18n/presentation-labels.js";
import { styleReference, type PublishingStyle } from "../ui/publishing-style-card.js";

export function stylesFrame(t: Translate) {
  return `<header class="styles-heading"><div><h1>${e(t("plugins.stylesTitle"))}</h1><p>${e(t("plugins.stylesHint"))}</p></div><div class="styles-actions"><button type="button" class="wb-button" data-style-action="library">${e(t("plugins.stylesLibrary"))}</button><button type="button" class="wb-button" data-style-action="packages">${e(t("plugins.stylesImport"))}</button></div></header><div class="styles-tabs" role="tablist" aria-label="${e(t("plugins.stylesTitle"))}"><button type="button" role="tab" data-style-tab="site" aria-selected="true">${e(t("plugins.stylesSites"))}</button><button type="button" role="tab" data-style-tab="channel" aria-selected="false">${e(t("plugins.stylesChannels"))}</button></div><div class="styles-filters"><input type="search" data-style-search placeholder="${e(t("plugins.stylesSearch"))}" aria-label="${e(t("plugins.stylesSearch"))}"><select data-style-filter aria-label="${e(t("plugins.stylesCompatibility"))}"></select><button type="button" class="wb-button" data-style-action="refresh">${e(t("plugins.stylesRefresh"))}</button></div><p class="styles-notice" role="status" data-style-notice></p><div class="styles-grid" data-style-grid></div><p class="styles-footer">${e(t("plugins.stylesVersionHint"))}</p>`;
}
export function styleDetail(t: Translate, style: PublishingStyle, installed: boolean) {
  return `<header><div><h2 id="stylePreviewTitle">${e(presentationLabel(t, style.value))}</h2><small>${e(styleReference(style))}</small></div><button type="button" class="wb-button" data-style-action="close">${e(t("documents.close"))}</button></header><p>${e(presentationLabel(t, style.value, "description"))}</p><p class="styles-preview-note">${e(t(style.kind === "channel" ? "plugins.stylesChannelSample" : "plugins.stylesSiteSample"))}</p>${style.kind === "channel" ? `<label class="styles-format">${e(t("publishing.format"))}<select data-style-format>${style.value.formats.map((format) => `<option value="${e(format)}">${e(format)}</option>`).join("")}</select></label>` : ""}<div class="styles-preview-content" data-style-preview></div><p role="status" data-style-notice></p><footer>${style.kind === "channel" ? `<button type="button" class="wb-button" data-style-action="configure">${e(t(installed ? "plugins.stylesEditPackage" : "plugins.stylesCopy"))}</button>` : ""}<button type="button" class="wb-button" data-style-action="export">${e(t("plugins.stylesExport"))}</button>${style.kind === "site" && !installed ? `<span>${e(t("plugins.stylesBuiltinSite"))}</span>` : ""}</footer>`;
}

export function styleNotice(node: HTMLElement, value: string, error = false) {
  renderNoticeBanner(node.querySelector<HTMLElement>("[data-style-notice]"), value, { error });
}

export function styleFailure(node: HTMLElement, error: unknown, t: Translate) {
  const payload = error instanceof PluginApiError ? error.payload : null;
  styleNotice(node, errorText(payload, t, "plugins.packageUnavailable"), true);
}
