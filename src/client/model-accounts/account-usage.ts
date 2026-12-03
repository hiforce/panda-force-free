import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import { getBrowserI18n, localizeText, setOpaqueText } from "../i18n/index.js";

// Quota percentages come from app-server, independently of thread token usage.
export function codexRateLimits(payload: unknown) {
  if (!isRecord(payload)) return null;
  const buckets = payload.rateLimitsByLimitId;
  if (isRecord(buckets) && isRecord(buckets.codex)) return buckets.codex;
  const legacy = payload.rateLimits;
  return isRecord(legacy) && (!legacy.limitId || legacy.limitId === "codex") ? legacy : null;
}

export function quotaWindows(limits: unknown) {
  const windows = isRecord(limits)
    ? [limits.primary, limits.secondary].map((value) => (isRecord(value) ? value : null))
    : [];
  return [300, 10080].map((minutes, index) => {
    const window =
      windows.find((value) => value?.windowDurationMins === minutes) ||
      (windows[index]?.windowDurationMins == null ? windows[index] : null);
    if (!window || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) return null;
    const usedPercent = Math.max(0, Math.min(100, window.usedPercent));
    const resetsAt =
      typeof window.resetsAt === "number" &&
      window.resetsAt > 0 &&
      Number.isFinite(window.resetsAt) &&
      Number.isFinite(new Date(window.resetsAt * 1000).getTime())
        ? window.resetsAt
        : null;
    return { usedPercent, remainingPercent: 100 - usedPercent, resetsAt };
  });
}

export function resetCountdown(resetsAt: number, now = Date.now()) {
  const remainingMinutes = Math.max(0, Math.ceil((resetsAt * 1000 - now) / 60000));
  const days = Math.floor(remainingMinutes / 1440);
  const hours = Math.floor((remainingMinutes % 1440) / 60);
  return { days, hours, minutes: remainingMinutes % 60 };
}

export function renderQuotaWindows(
  container: Element,
  limits: unknown,
  { t = getBrowserI18n().t, locale = "en", now = Date.now() }: { t?: Translate; locale?: string; now?: number } = {},
) {
  const document = container.ownerDocument;
  container.replaceChildren();
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  quotaWindows(limits).forEach((window, index) => {
    if (index === 0 && !window) return;
    const card = document.createElement("div");
    card.className = "usage-card";
    const heading = document.createElement("strong");
    localizeText(heading, index === 0 ? "common.5HourLimit" : "common.weeklyLimit", undefined, t);
    card.append(heading);
    if (window) {
      const summary = document.createElement("p");
      setOpaqueText(
        summary,
        `${formatter.format(window.usedPercent)}% ${t("usage.used")} · ${formatter.format(window.remainingPercent)}% ${t("usage.remaining")}`,
      );
      const progress = document.createElement("progress");
      progress.max = 100;
      progress.value = window.usedPercent;
      progress.setAttribute("aria-label", heading.textContent ?? "");
      const reset = document.createElement("small");
      setOpaqueText(
        reset,
        window.resetsAt
          ? `${t("usage.resetsAt")}: ${t("usage.resetsInDaysdHourshMinutesm", resetCountdown(window.resetsAt, now))}`
          : t("usage.resetTimeUnavailable"),
      );
      card.append(summary, progress, reset);
    } else {
      const empty = document.createElement("p");
      localizeText(empty, "usage.usageDataUnavailable", undefined, t);
      card.append(empty);
    }
    container.append(card);
  });
}
