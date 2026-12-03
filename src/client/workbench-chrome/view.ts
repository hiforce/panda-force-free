import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { ChromeMenu, WorkbenchChromeOptions, WorkbenchLayout } from "../contracts/workbench-chrome.js";
import { escapeHtml } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageAttributes, messageHtml, setMessageHtml, SUPPORTED_LOCALES, resolveLocale } from "../i18n/index.js";
import { readThemePreference, THEME_OPTIONS, type ThemePreference } from "../core/theme.js";

/** Local outline glyphs match the existing 24-pixel icon grid. */
export function chromeIcon(kind: string) {
  const paths: Record<string, string> = {
    appearance:
      '<circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" opacity=".35"/>',
    fullscreen: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
    exitFullscreen: '<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5"/>',
    width: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v14m8-14v14"/>',
  };
  return Object.hasOwn(paths, kind)
    ? `<span class="icon-slot"><svg viewBox="0 0 24 24" aria-hidden="true">${paths[kind]}</svg></span>`
    : codexIcon(kind);
}

export function createChromeView(t: Translate) {
  const toolbar = document.createElement("div");
  toolbar.className = "workbench-chrome";
  const controls = [
    ["search", "search", "common.searchAnything", "chrome-search"],
    ["language", "globe", "shell.language", "chrome-desktop"],
    ["appearance", "appearance", "shell.appearance", "chrome-desktop"],
    ["layout", "width", "shell.layout", "chrome-desktop"],
    ["fullscreen", "fullscreen", "shell.fullscreen", "chrome-fullscreen chrome-desktop"],
    ["preferences", "slidersHorizontal", "shell.preferences", "chrome-mobile"],
    ["profile", "userRound", "shell.profile", "chrome-profile"],
  ] as const;
  setMessageHtml(
    toolbar,
    controls
      .map(
        ([action, icon, key, className]) =>
          `<button type="button" class="chrome-control ${className}" data-chrome-menu="${action}" ${messageAttributes("aria-label", key, undefined, t)} ${messageAttributes("title", key, undefined, t)} ${["search", "fullscreen"].includes(action) ? "" : 'aria-haspopup="dialog" aria-controls="workbenchPreferences" aria-expanded="false"'}>${chromeIcon(icon)}<span class="chrome-control-label">${messageHtml(key, undefined, t)}</span></button>`,
      )
      .join(""),
  );
  const dialog = document.createElement("dialog");
  dialog.id = "workbenchPreferences";
  dialog.className = "workbench-preferences";
  dialog.setAttribute("aria-labelledby", "workbenchPreferencesTitle");
  document.body.append(dialog);
  return { toolbar, dialog };
}

const THEME_HINTS: Record<Exclude<ThemePreference, "system">, MessageId> = {
  light: "shell.lightHint",
  dark: "shell.graphiteHint",
  silk: "shell.silkHint",
  aurora: "shell.auroraHint",
};

interface MenuContext {
  t: Translate;
  i18n: WorkbenchChromeOptions["i18n"];
  layout: WorkbenchLayout;
  mobile: boolean;
  logoutState: "idle" | "pending" | "failed";
  options: Pick<WorkbenchChromeOptions, "readSidebar" | "readDetails" | "hasSession">;
}

export function renderChromeMenu(menu: ChromeMenu, { t, i18n, layout, mobile, logoutState, options }: MenuContext) {
  const label = (key: MessageId) => messageHtml(key, undefined, t);
  const option = (action: string, value: string, name: string, detail = "", leading = "", selected = false) =>
    `<button type="button" class="chrome-option${selected ? " selected" : ""}" data-chrome-action="${action}" data-value="${escapeHtml(value)}"${["locale", "theme", "width"].includes(action) ? ` aria-pressed="${selected}"` : ""}${action === "logout" && logoutState === "pending" ? " disabled" : ""}>${leading}<span class="chrome-option-copy"><strong>${name}</strong>${detail ? `<small>${detail}</small>` : ""}</span>${selected ? chromeIcon("check") : ""}</button>`;
  const localeName = () =>
    i18n.preference === "system"
      ? t("shell.followBrowser")
      : SUPPORTED_LOCALES.find((item) => item.code === i18n.preference)?.name || "English";
  let body = "";
  switch (menu) {
    case "preferences": {
      body =
        option("menu", "language", label("shell.language"), escapeHtml(localeName()), chromeIcon("globe")) +
        option(
          "menu",
          "appearance",
          label("shell.appearance"),
          label(THEME_OPTIONS.find((item) => item.id === readThemePreference())?.labelKey || "common.systemDefault"),
          chromeIcon("appearance"),
        ) +
        option("menu", "layout", label("shell.layout"), "", chromeIcon("width"));
      break;
    }
    case "language": {
      body =
        `<p class="chrome-menu-hint">${label("shell.languageHint")}</p>` +
        (i18n.locale !== resolveLocale(i18n.preference, globalThis.navigator?.languages || [])
          ? `<p class="chrome-menu-hint" role="status">${label("shell.languagePackUnavailable")}</p>`
          : "") +
        option(
          "locale",
          "system",
          label("shell.followBrowser"),
          "",
          chromeIcon("monitor"),
          i18n.preference === "system",
        ) +
        SUPPORTED_LOCALES.map((locale) =>
          option(
            "locale",
            locale.code,
            escapeHtml(locale.name),
            "",
            `<span class="chrome-language-code" aria-hidden="true">${escapeHtml(locale.code === "en" ? "EN" : "中")}</span>`,
            i18n.preference === locale.code,
          ),
        ).join("");
      break;
    }
    case "appearance": {
      body =
        `<p class="chrome-menu-hint">${label("shell.appearanceHint")}</p>` +
        THEME_OPTIONS.map((theme) =>
          option(
            "theme",
            theme.id,
            label(theme.labelKey),
            theme.id === "system" ? "" : label(THEME_HINTS[theme.id]),
            theme.id === "system"
              ? chromeIcon("monitor")
              : `<span class="chrome-theme-swatch chrome-swatch-${theme.id}" aria-hidden="true"></span>`,
            readThemePreference() === theme.id,
          ),
        ).join("");
      break;
    }
    case "layout": {
      const toggle = (panel: "navigation" | "details", key: MessageId, enabled: boolean, icon: string) =>
        `<button type="button" class="chrome-option" data-chrome-action="panel" data-value="${panel}" role="switch" aria-checked="${enabled}">${chromeIcon(icon)}<span class="chrome-option-copy"><strong>${label(key)}</strong></span><span class="pf-switch-track" aria-hidden="true"></span></button>`;
      if (!mobile) {
        body +=
          `<p class="chrome-menu-label">${label("shell.appWidth")}</p>` +
          (["comfortable", "wide", "fill"] as const)
            .map((width) =>
              option(
                "width",
                width,
                label(`shell.${width}`),
                label(`shell.${width}Hint`),
                `<span class="chrome-width-preview ${width}" aria-hidden="true"></span>`,
                width === layout.readWidth(),
              ),
            )
            .join("") +
          '<div class="chrome-menu-divider"></div>';
      }
      body +=
        `<p class="chrome-menu-label">${label("shell.panels")}</p>` +
        toggle("navigation", "shell.navigation", options.readSidebar(), "panelLeft");
      if (options.hasSession()) body += toggle("details", "shell.sessionDetails", options.readDetails(), "panelRight");
      if (!mobile)
        body +=
          '<div class="chrome-menu-divider"></div>' +
          option(
            "focus",
            "",
            label(layout.isFocused() ? "shell.exitFocus" : "shell.focusMode"),
            label("shell.focusHint"),
            chromeIcon("columns2"),
            layout.isFocused(),
          );
      if (document.fullscreenEnabled)
        body += option(
          "fullscreen",
          "",
          label(document.fullscreenElement ? "shell.exitFullscreen" : "shell.browserFullscreen"),
          "",
          chromeIcon(document.fullscreenElement ? "exitFullscreen" : "fullscreen"),
        );
      body += option("restore", "", label("shell.restoreLayout"), "", chromeIcon("refreshCw"));
      body += `<p class="chrome-menu-hint chrome-menu-footnote">${label("shell.layoutHint")}</p>`;
      break;
    }
    case "profile": {
      body =
        option("settings", "profile", label("shell.personalSettings"), "", chromeIcon("userRound")) +
        option("settings", "general-settings", label("common.settings"), "", chromeIcon("settings")) +
        option("settings", "keyboard-shortcuts", label("shell.keyboardShortcuts"), "", chromeIcon("command"));
      if (document.getElementById("pandaLogout"))
        body +=
          (logoutState === "failed"
            ? `<p role="alert" class="chrome-menu-hint">${label("shell.logoutFailed")}</p>`
            : "") +
          '<div class="chrome-menu-divider" role="separator"></div>' +
          option(
            "logout",
            "",
            label(logoutState === "pending" ? "shell.loggingOut" : "common.logOut"),
            "",
            chromeIcon("logOut"),
          );
      break;
    }
  }
  const heading: MessageId = `shell.${menu}`;
  return `<header class="chrome-menu-heading">${mobile && menu !== "preferences" && menu !== "profile" ? `<button type="button" class="chrome-menu-back" data-chrome-action="menu" data-value="preferences" ${messageAttributes("aria-label", "shell.preferences", undefined, t)}>${chromeIcon("arrowLeft")}</button>` : ""}<h2 id="workbenchPreferencesTitle" tabindex="-1">${label(heading)}</h2><button type="button" class="chrome-menu-close" data-chrome-action="close" ${messageAttributes("aria-label", "common.close", undefined, t)}>${chromeIcon("x")}</button></header><div class="chrome-menu-body">${body}</div>`;
}
