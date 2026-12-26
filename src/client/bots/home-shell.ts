import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { botControls } from "./ui.js";

const homeCounts = {
  bots: "bots.summaryBots",
  running: "bots.summaryRunning",
  attention: "bots.summaryAttention",
  integrations: "bots.summaryIntegrations",
} as const;

export function botHomeHeading(t: Translate, pending = false) {
  const { h, button, iconButton, icon, attributes } = botControls(t);
  return `<header class="bot-home-heading bot-management-heading">
    <div class="bot-management-context">
      <h1 data-bot-title>${h("bots.homeTitle")}</h1>
      <dl class="bot-home-summary">${Object.entries(homeCounts)
        .map(([key, label]) => `<div><dt>${h(label)}</dt><dd data-summary="${key}">—</dd></div>`)
        .join("")}</dl>
    </div>
    <div class="bot-management-tools"${pending ? " inert" : ""}>
      <div class="wb-form bot-home-search"><label class="wb-field">
        <span class="sr-only">${h("bots.searchLabel")}</span>
        <span class="wb-control-with-icon">${codexIcon("search")}<input type="search" data-bot-search maxlength="160" ${attributes("placeholder", "bots.searchLabel")}></span>
      </label></div>
      <div class="bot-record-actions">
        ${iconButton("cli.botRefresh", "refreshCw", "data-refresh")}
        <a class="wb-button bot-management-tasks" href="/bots/tasks" data-wb="route" data-route="/bots/tasks" ${attributes("aria-label", "cli.botAllTasks")} ${attributes("title", "cli.botAllTasks")}>${icon("list")}<span class="bot-management-tasks-label">${h("cli.botAllTasks")}</span></a>
        ${button("cli.botCreate", "data-new-bot", true)}
      </div>
    </div>
  </header>`;
}

// Both network waits share the same geometry. Only the mounted view owns interactive controls.
export function botHomeLoading(t: Translate) {
  const row = `<div class="bot-manager-row" aria-hidden="true">
 <div class="bot-manager-identity"><span class="bot-avatar"></span><div class="bot-placeholder-label"><i></i><i></i></div></div>
 <div class="bot-manager-activity"><i></i><i></i></div>
 <div class="bot-record-actions"><i></i><i></i><i></i><i></i></div>
 </div>`;
  return `<div data-bot-loading class="bot-placeholders"><span class="sr-only" role="status">${botControls(t).h("cli.botLoading")}</span>${row.repeat(3)}</div>`;
}
