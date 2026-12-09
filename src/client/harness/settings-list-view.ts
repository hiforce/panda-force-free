import { escapeHtml as e } from "../../shared/html.js";
import { runtimeModels } from "../../shared/harness/runtime-selection.js";
import type { HarnessCatalog, HarnessPingResult, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import { connectionSource, runtimeDefault, runtimeMark, runtimeStatus, sourceLabel } from "./settings-presentation.js";

export interface PingView {
  testing: boolean;
  recover: boolean;
  result?: HarnessPingResult;
}

function pingResult(t: Translate, result: HarnessPingResult) {
  const status = t(
    result.status === "complete"
      ? "harness.pingPassed"
      : result.status === "uncertain"
        ? "harness.pingUncertain"
        : "harness.pingFailed",
    { seconds: (result.elapsedMs / 1000).toFixed(1) },
  );
  const error = result.error
    ? t(`harness.error${result.error[0]!.toUpperCase()}${result.error.slice(1)}` as MessageId)
    : "";
  return `<div class="harness-ping-result" data-status="${result.status}" role="status"><span class="harness-result-icon" aria-hidden="true">${codexIcon(result.status === "complete" ? "check" : "info")}</span><div><strong>${e(status)}</strong>${result.reply ? `<p>${e(result.reply)}</p>` : ""}${error ? `<p>${e(error)}</p>` : ""}</div></div>`;
}

function actionMenu(t: Translate, runtime: HarnessRuntimeView, named: (id: MessageId) => string) {
  if (runtime.isDefault) return '<span class="harness-menu-spacer" aria-hidden="true"></span>';
  const id = e(runtime.id);
  const label = named("harness.moreActions");
  return `<button class="wb-button harness-more-button" type="button" data-harness-more="${id}" aria-label="${label}" title="${label}" aria-haspopup="menu" aria-expanded="false">${codexIcon("ellipsis")}</button><div class="harness-action-menu" data-harness-menu="${id}" hidden aria-label="${label}"><button type="button" data-harness-toggle="${id}" aria-label="${named(runtime.enabled ? "harness.disable" : "harness.enable")}">${codexIcon(runtime.enabled ? "pause" : "play")}${e(t(runtime.enabled ? "harness.disable" : "harness.enable"))}</button><button type="button" class="danger" data-harness-delete="${id}" aria-label="${named("harness.remove")}">${codexIcon("trash")}${e(t("harness.remove"))}</button></div>`;
}

function runtimeRow(t: Translate, runtime: HarnessRuntimeView, { testing, recover, result }: PingView) {
  const action = testing
    ? "harness.pinging"
    : recover
      ? "harness.pingRecover"
      : result
        ? "harness.pingAgain"
        : "harness.ping";
  const id = e(runtime.id);
  const named = (action: MessageId) => e(t("harness.pingNamed", { name: runtime.name, action: t(action) }));
  const model = runtimeModels(runtime).find(({ id }) => id === runtime.defaultModel)?.label ?? runtime.defaultModel;
  return `<article class="harness-runtime-row" data-runtime-state="${runtime.enabled ? "enabled" : "disabled"}">
    <button type="button" class="harness-runtime-identity" data-runtime-id="${id}" aria-label="${named("harness.edit")}">
      ${runtimeMark(runtime.kind)}
      <span class="harness-runtime-copy"><span class="harness-runtime-name"><strong>${e(runtime.name)}</strong>${runtimeDefault(t, runtime)}</span>
      <span class="harness-runtime-meta">${e(t(sourceLabel(connectionSource(runtime))))}${model && !runtime.name.includes(model) ? `<span class="harness-runtime-model">${e(model)}</span>` : ""}${runtime.creationSupported ? `<span class="harness-runtime-creation" data-enabled="${runtime.creationEnabled === true}">· ${e(t(runtime.creationEnabled ? "harness.creationOn" : "harness.creationOff"))}</span>` : ""}</span></span>
    </button>
    <div class="harness-runtime-health">${runtimeStatus(t, runtime)}</div>
    <div class="harness-row-actions">
      <button type="button" class="wb-button harness-test-button" data-harness-ping="${id}" ${runtime.enabled ? "" : "data-runtime-disabled disabled"} aria-label="${named(action)}">${testing ? busyIndicator : codexIcon("messageSquare")}<span>${e(t(action))}</span></button>
      <button type="button" class="wb-button harness-edit-button" data-runtime-edit="${id}" aria-label="${named("harness.edit")}">${codexIcon("pencil")}<span>${e(t("harness.edit"))}</span></button>
      ${actionMenu(t, runtime, named)}
    </div>
    ${result && !recover ? pingResult(t, result) : ""}
  </article>`;
}

export function runtimeList(t: Translate, catalog: HarnessCatalog, ping: (id: string) => PingView) {
  return `<div class="harness-runtime-list">${catalog.runtimes.length ? catalog.runtimes.map((runtime) => runtimeRow(t, runtime, ping(runtime.id))).join("") : `<div class="harness-empty"><span aria-hidden="true">${codexIcon("plug")}</span><p>${e(t("harness.empty"))}</p></div>`}</div>
    <div class="harness-list-note">${codexIcon("info")}<div><p>${e(t("harness.pingHint"))}</p><p>${e(t("harness.defaultHint"))}</p></div></div>`;
}
