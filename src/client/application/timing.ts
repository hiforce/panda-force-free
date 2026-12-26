import type { TimingPort, TurnTiming } from "../contracts/conversation-ports.js";
import type { FeatureOptions } from "./ports.js";
import { localizeAttribute, localizeText } from "../i18n/index.js";
import { findElement, findElements } from "../core/dom.js";

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Owns message timestamps and worked-duration projections.
export function assembleTiming({
  renderBatch,
  mutations,
  i18n,
  state,
  t,
}: FeatureOptions<"renderBatch" | "mutations" | "i18n" | "state" | "t", never, "timing">): TimingPort {
  function timestampSeconds(value: unknown) {
    if (value instanceof Date) value = value.getTime();
    if (typeof value === "string" && value.trim() && !/^\d+(?:\.\d+)?$/.test(value)) value = Date.parse(value);
    if (typeof value !== "string" && typeof value !== "number") return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return null;
    return number > 1e12 ? number / 1000 : number;
  }
  function messageClock(timestamp: unknown) {
    const seconds = timestampSeconds(timestamp);
    if (!seconds) return null;
    return new Intl.DateTimeFormat(i18n.locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "short",
    }).format(new Date(seconds * 1000));
  }
  function recordTurnTiming(turnId: string, turn: TurnTiming = {}) {
    if (!turnId) return;
    const timing = { ...state.turnTimings.get(turnId) };
    const started = timestampSeconds(turn.startedAt ?? turn.startedAtMs),
      completed = timestampSeconds(turn.completedAt ?? turn.completedAtMs);
    if (started) timing.started = started;
    if (completed) timing.completed = completed;
    mutations.collection("turnTimings").set(turnId, timing);
    const timeline = state.turns.get(turnId);
    if (!timeline) return;
    if (timing.started) timeline.dataset.turnStartedAt = String(timing.started);
    if (timing.completed) timeline.dataset.turnCompletedAt = String(timing.completed);
  }
  function setMessageTime(el: HTMLElement, timestamp: unknown, label: string) {
    const clock = messageClock(timestamp);
    if (!el || !clock) return;
    el.dataset.messageTime = clock;
    localizeAttribute(el, "title", label, { time: clock }, t);
    localizeAttribute(el, "aria-label", label, { time: clock }, t);
  }
  function formatWorkedDuration(durationMs: number) {
    if (!Number.isFinite(durationMs) || durationMs < 1000) return null;
    return i18n.format.duration(durationMs);
  }
  function turnDurationMs(turn: TurnTiming = {}) {
    const { durationMs, startedAt, completedAt, startedAtMs, completedAtMs } = turn;
    if (finiteNumber(durationMs)) return durationMs;
    if (finiteNumber(startedAt) && finiteNumber(completedAt)) return Math.max(0, (completedAt - startedAt) * 1000);
    if (finiteNumber(startedAtMs) && finiteNumber(completedAtMs)) return Math.max(0, completedAtMs - startedAtMs);
    return undefined;
  }
  function syncWorkedForDivider(turnId: string, durationMs?: number | null) {
    if (renderBatch.active) return;
    const turn = state.turns.get(turnId),
      divider = state.dividers.get(turnId);
    if (!turn || !divider) return;
    if (Number.isFinite(durationMs)) turn.dataset.durationMs = String(durationMs);
    const hasActivity = Boolean(findElement("[data-agent-activity-group]:not([hidden])", turn)),
      hasFinal = [...findElements("[data-local-conversation-final-assistant]", turn)].some(
        (message) => message.textContent?.trim() || findElement("img", message),
      );
    divider.hidden = !(hasActivity && hasFinal);
    const duration = formatWorkedDuration(Number(turn.dataset.durationMs));
    localizeText(
      findElement("span", divider),
      duration ? "common.workedDuration" : "common.worked",
      duration ? { duration } : undefined,
      t,
    );
  }
  return {
    timestampSeconds,
    syncWorkedForDivider,
    recordTurnTiming,
    turnDurationMs,
    setMessageTime,
  };
}
