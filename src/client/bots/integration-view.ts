import type { BotConnectionView, BotIntegrationView } from "../../shared/bots/integrations.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { botUi, botDate } from "./ui.js";
import { integrationTabs, type IntegrationResultsView } from "./integration-results.js";

const runIds: Record<string, MessageId> = {
  queued: "bots.runQueued",
  collecting: "bots.runCollecting",
  processing: "bots.runProcessing",
  delivering: "bots.runDelivering",
  complete: "bots.runComplete",
  review: "bots.runReview",
  failed: "bots.runFailed",
  canceled: "bots.runCanceled",
};
const deliveryIds: Record<string, MessageId> = {
  queued: "bots.deliveryQueued",
  dispatching: "bots.deliveryDispatching",
  sent: "bots.deliverySent",
  unknown: "bots.deliveryUnknown",
  failed: "bots.deliveryFailed",
  canceled: "bots.deliveryCanceled",
  draft: "bots.replyDraft",
};
const connectionIds: Record<string, MessageId> = {
  ready: "bots.connectionReady",
  unverified: "bots.connectionUnverified",
  error: "bots.connectionError",
  disabled: "bots.connectionDisabled",
};
interface IntegrationPageView extends IntegrationResultsView {
  botId: string;
  connectionsOpen: boolean;
  connections: BotConnectionView[];
  integrations: BotIntegrationView[];
  selected: string;
}

export function botIntegrationsPage(view: IntegrationPageView, t: Translate) {
  const {
    botId,
    connectionsOpen,
    connections,
    integrations,
    selected,
    tab,
    loading,
    channelItems,
    runItems,
    receiptItems,
    next,
  } = view;
  const { h, button } = botUi(t);
  const failure = (code?: string) =>
    code
      ? h(
          code === "dailyLimit"
            ? "bots.quotaReached"
            : code === "alreadyReplied"
              ? "bots.alreadyReplied"
              : code.includes("source") || ["authentication", "rateLimited"].includes(code)
                ? "bots.sourceError"
                : "bots.draftReview",
        )
      : "";
  return `<section class="bot-integrations"><div class="bot-record-actions">${button("bots.newIntegration", "data-add-integration", true)}${button("bots.connections", `data-connections aria-expanded="${connectionsOpen}"`)}</div>
      ${connectionsOpen ? `<section class="bot-integration-section"><header><h2>${h("bots.connections")}</h2>${button("bots.newConnection", "data-add-connection")}</header><p>${h("bots.connectionHint")}</p><div class="bot-integration-list">${connections.map((c) => `<article class="bot-integration-row"><div><strong data-i18n-ignore>${e(c.name)}</strong><small>${h(c.kind === "slack" ? "bots.slack" : "bots.gmail")} · ${h(connectionIds[c.state]!)}${c.account ? ` · <span data-i18n-ignore>${e(c.account)}</span>` : ""}</small></div><div class="bot-record-actions">${button("bots.edit", `data-edit-connection="${e(c.id)}"`)}${button(c.state === "disabled" ? "bots.enableConnection" : "bots.disableConnection", `data-toggle-connection="${e(c.id)}"`)}${button("bots.testConnection", `data-test="${e(c.id)}" ${c.state === "disabled" ? "disabled" : ""}`)}</div></article>`).join("") || `<p>${h("bots.noResults")}</p>`}</div></section>` : ""}
      <section class="bot-integration-section"><div class="bot-integration-list">${integrations.map((entry) => `<article class="bot-integration-row" data-selected="${entry.config.id === selected}"><div><button class="wb-button bot-integration-name" data-select-integration="${e(entry.config.id)}" data-integration-focus="${e(entry.config.id)}"><strong data-i18n-ignore>${e(entry.config.name)}</strong></button><small>${h(entry.config.enabled ? "bots.active" : "bots.paused")} · ${h(entry.config.source.kind === "rss" ? "bots.rss" : "bots.gmail")}${entry.nextRunAt ? ` · ${h("bots.nextRun")} <time>${e(botDate(entry.nextRunAt))}</time>` : ""}</small></div><div class="bot-record-actions">${button("bots.edit", `data-edit-integration="${e(entry.config.id)}"`)}${button("bots.previewSource", `data-run="${e(entry.config.id)}" data-preview="true" data-integration-focus="${e(entry.config.id)}-preview"`)}${button("bots.runNow", `data-run="${e(entry.config.id)}" data-integration-focus="${e(entry.config.id)}-run"`)}</div></article>`).join("") || `<p>${h("bots.noIntegrations")}</p>`}</div></section>
      ${
        selected
          ? `<section class="bot-integration-section"><nav class="bot-record-actions" aria-label="${e(t("bots.viewResults"))}">${integrationTabs.map(([key, label]) => button(label, `data-tab="${key}" data-integration-focus="tab-${key}" aria-pressed="${key === tab}"`, key === tab)).join("")}</nav><div class="bot-integration-results" aria-busy="${loading}">${
              loading
                ? `<p role="status">${h("common.loadingPage")}</p>`
                : tab === "channel"
                  ? channelItems
                      .map(
                        (m) =>
                          `<article class="bot-channel-message"><header><h3 data-i18n-ignore>${e(m.title ?? "")}</h3><time>${e(botDate(m.createdAt))}</time></header><div class="bot-channel-text" data-i18n-ignore>${e(m.text)}</div>${m.sources
                            .filter((s) => !!s.url)
                            .map(
                              (s) =>
                                `<a href="${e(s.url)}" target="_blank" rel="noreferrer" data-i18n-ignore>${e(s.title)}</a>`,
                            )
                            .join(
                              "",
                            )}${m.reply ? `<section class="bot-mail-draft"><h4>${h("bots.replyDraft")}</h4><p>${h("bots.recipient")}: <span data-i18n-ignore>${e(m.reply.to)}</span></p><div class="bot-channel-text" data-i18n-ignore>${e(m.reply.text)}</div><p>${h(deliveryIds[m.reply.state] ?? "bots.draftReview")}</p>${m.draftFailure ? `<p>${failure(m.draftFailure)}</p>` : ""}${["draft", "failed"].includes(m.reply.state) ? button("bots.sendReply", `data-send-reply="${e(m.id)}"`) : ""}</section>` : ""}</article>`,
                      )
                      .join("")
                  : tab === "runs"
                    ? runItems
                        .map(
                          (r) =>
                            `<article class="bot-integration-row"><div><strong>${h(runIds[r.state] ?? "bots.runReview")}${r.preview ? ` · ${h("bots.previewSource")}` : ""}</strong><small>${e(botDate(r.createdAt))} · ${e(t("bots.collected", { count: String(r.itemCount) }))}</small>${r.failure ? `<p>${failure(r.failure)}</p>` : ""}</div><div class="bot-record-actions">${r.preview && r.state === "complete" ? button("bots.previewItems", `data-preview-run="${e(r.id)}"`) : ""}${r.taskIds.length ? `<a class="wb-button" data-wb="route" data-route="/bots/${botId}/tasks" href="/bots/${botId}/tasks">${h("bots.tasks")}</a>` : ""}${!["complete", "failed", "canceled"].includes(r.state) ? button("bots.cancelRun", `data-cancel-run="${e(r.id)}"`) : ""}</div></article>`,
                        )
                        .join("")
                    : receiptItems
                        .map(
                          (r) =>
                            `<article class="bot-integration-row"><div><strong>${h(r.kind === "slack" ? "bots.slack" : "bots.gmail")}</strong><small>${h(deliveryIds[r.state] ?? "bots.deliveryUnknown")}</small>${r.failure ? `<p>${failure(r.failure)}</p>` : ""}${r.receipt ? `<small data-i18n-ignore>${e(r.receipt.id)}</small>` : ""}</div><div class="bot-record-actions">${r.state === "unknown" && r.kind === "gmail" ? button("bots.checkSent", `data-reconcile="${e(r.id)}"`) : ""}${r.state === "failed" ? button("bots.retryDelivery", `data-retry="${e(r.id)}"`) : ""}</div></article>`,
                        )
                        .join("") || `<p>${h("bots.noResults")}</p>`
            }</div>${next ? button("bots.more", 'data-more data-integration-focus="more"') : ""}</section>`
          : ""
      }</section>`;
}
