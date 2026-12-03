import type { DataView } from "../../shared/data-view.js";
import type { TokenUsage } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { localizeAttribute } from "../i18n/index.js";

function contextUsageValue(tokenUsage: DataView<TokenUsage> | undefined) {
  const contextWindow = Number(tokenUsage?.modelContextWindow),
    totalTokens = Number(tokenUsage?.last?.totalTokens);
  if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(totalTokens) || totalTokens < 0)
    return null;
  const usedTokens = Math.min(totalTokens, contextWindow),
    percent = (usedTokens / contextWindow) * 100;
  return Number.isFinite(percent)
    ? { percent, usedTokens, contextWindow, remainingTokens: Math.max(contextWindow - usedTokens, 0) }
    : null;
}

export function renderContextUsage(
  indicator: HTMLElement,
  tokenUsage: DataView<TokenUsage> | undefined,
  t: Translate,
) {
  const usage = contextUsageValue(tokenUsage);
  if (!usage) {
    indicator.hidden = true;
    indicator.removeAttribute("data-tooltip");
    return;
  }
  const percent = Math.max(0, Math.min(usage.percent, 100)),
    rounded = Math.round(percent),
    remaining = Math.max(0, 100 - rounded),
    usedThousands = Math.round(usage.usedTokens / 1000),
    windowThousands = Math.round(usage.contextWindow / 1000);
  indicator.hidden = false;
  indicator.style.setProperty("--context-percent", String(percent));
  localizeAttribute(indicator, "aria-label", "common.contextLabel", { percent: rounded }, t);
  localizeAttribute(
    indicator,
    "data-tooltip",
    "common.contextTooltip",
    { percent: rounded, remaining, used: usedThousands, total: windowThousands },
    t,
  );
}
