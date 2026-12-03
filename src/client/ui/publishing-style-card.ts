import type { SiteThemeDescriptor } from "../../shared/presentation/themes.js";
import { builtinChannelTemplates, type ChannelTemplateDescriptor } from "../../shared/presentation/templates.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { presentationLabel } from "../i18n/presentation-labels.js";

export type PublishingStyle =
  { kind: "site"; value: SiteThemeDescriptor } | { kind: "channel"; value: ChannelTemplateDescriptor };
export const styleReference = (style: PublishingStyle) => `${style.value.id}@${style.value.version}`;
export const styleKey = (style: PublishingStyle) => `${style.kind}:${styleReference(style)}`;
const isBuiltinStyle = (style: PublishingStyle) =>
  style.kind === "site"
    ? style.value.kind === "builtin"
    : builtinChannelTemplates.list().some((item) => item.id === style.value.id && item.version === style.value.version);

function styleThumbnail(style: PublishingStyle) {
  const profile = style.kind === "site" ? style.value.profile : null;
  const accent = profile?.accent || (style.kind === "channel" ? style.value.style.accent : "#4c50c6");
  const color = /^#[a-f0-9]{6}$/i.test(accent) ? accent : "#4c50c6";
  return `<span class="style-thumbnail" data-layout="${e(profile?.layout || (style.kind === "site" ? "package" : "reader"))}" data-serif="${profile?.font === "serif" || (style.kind === "channel" && style.value.style.font === "Georgia,serif")}"><span class="style-mini-nav" style="background-color:${e(color)}"></span><span class="style-mini-body"><span class="style-mini-title" style="color:${e(color)}">Aa</span><span class="style-mini-line"></span><span class="style-mini-line"></span><span class="style-mini-quote" style="border-color:${e(color)}"></span><span class="style-mini-line"></span><span class="style-mini-line"></span></span></span>`;
}
export function styleCard(t: Translate, style: PublishingStyle, selected = false, action = "preview") {
  return `<button type="button" class="style-card" data-style-action="${e(action)}" data-style-key="${e(styleKey(style))}" aria-pressed="${selected}">${styleThumbnail(style)}<span class="style-card-copy"><strong>${e(presentationLabel(t, style.value))}</strong><span>${e(style.kind === "site" ? style.value.engine : style.value.formats.join(" · "))}</span><small>${e(t(isBuiltinStyle(style) ? "plugins.stylesBuiltin" : "plugins.stylesInstalled"))} · ${e(style.value.version)}</small></span></button>`;
}
