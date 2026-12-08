import { escapeHtml } from "../../shared/html.js";
import type { HarnessConnectionSource, HarnessKind, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";

const runtimeGlyph: Record<HarnessKind, string> = {
  codex: "terminal",
  "grok-build": "code",
  zcode: "command",
  antigravity: "compass",
  "claude-code": "sparkles",
  "minimax-code": "bot",
  "qwen-code": "messageSquare",
};

export const sourceLabel = (source: HarnessConnectionSource): MessageId =>
  source === "host" ? "harness.sourceHost" : source === "remote" ? "harness.sourceRemote" : "harness.sourceProcess";

export function connectionSource(profile: { connectionSource?: HarnessConnectionSource; deployment: string }) {
  return profile.connectionSource ?? (profile.deployment === "remote" ? "remote" : "process");
}

export function runtimeMark(kind?: HarnessKind) {
  return `<span class="harness-runtime-mark" aria-hidden="true">${codexIcon(kind ? runtimeGlyph[kind] : "plug")}</span>`;
}

export function runtimeStatus(t: Translate, runtime: HarnessRuntimeView) {
  const state = runtime.enabled ? runtime.status : "disabled";
  return `<span class="harness-runtime-status" data-status="${state}"><i aria-hidden="true"></i>${escapeHtml(t(`harness.${state}`))}</span>`;
}

export function runtimeDefault(t: Translate, runtime?: HarnessRuntimeView) {
  return runtime?.isDefault
    ? `<span class="harness-runtime-default" title="${escapeHtml(t("harness.default"))}">${escapeHtml(t("common.default"))}</span>`
    : "";
}
