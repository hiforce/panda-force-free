import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { MemoryLegacySessionView, MemorySessionSummary } from "../../shared/project-memory/contracts.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeAttribute, localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";

import { historyChoice, backfillStatus } from "./memory-backfill.js";
import type { MemoryBackfillTask } from "../../shared/project-memory/contracts.js";
type Button = { label: MessageId; icon: string; action?: string };
type Status = { label: MessageId; description?: MessageId; tone?: "active" | "paused" };
type Controls = Status & {
  counts?: { contributions: number; recalls?: number };
  manualCount?: number;
  main?: Button;
  secondary?: Button;
  settings?: Button;
};

const viewButton: Button = { label: "sessions.memoryView", icon: "list", action: "memory-details" };
const enableButton: Button = { label: "sessions.memoryEnableAction", icon: "play" };
const pauseButton: Button = { label: "sessions.memoryPause", icon: "pause" };
const resumeButton: Button = { label: "sessions.memoryResume", icon: "play" };

export function legacyMemoryControls({ automatic, canSave, entries }: MemoryLegacySessionView): Controls {
  const running = automatic.enabled && !automatic.paused;
  const records = entries.length ? { ...viewButton, action: "memory-legacy-details" } : undefined;
  const label = automatic.paused
    ? "sessions.memoryInspectorPaused"
    : running
      ? automatic.organizerEnabled
        ? "sessions.memoryInspectorOn"
        : "sessions.memoryOrganizerOff"
      : "sessions.memoryInspectorOff";
  const description =
    !automatic.paused && !automatic.organizerEnabled
      ? "sessions.memoryOrganizerHint"
      : automatic.paused
        ? "sessions.memoryPausedHint"
        : "sessions.memoryNativeStartsNow";
  return {
    label,
    description,
    tone: running ? "active" : automatic.paused ? "paused" : undefined,
    counts: automatic.enabled ? { contributions: automatic.contributed } : undefined,
    manualCount: entries.length,
    main: canSave ? (running ? pauseButton : automatic.paused ? resumeButton : enableButton) : records,
    secondary: canSave
      ? { label: "sessions.memoryManualSave", icon: "listChecks", action: "memory-legacy-save" }
      : undefined,
    settings: canSave ? records : undefined,
  };
}

function managedStatus(view: MemorySessionSummary, write: boolean, pending: boolean): Status {
  const { policy, source, backfill } = view;
  if (source.paused)
    return { label: "sessions.memoryInspectorPaused", description: "sessions.memoryPausedHint", tone: "paused" };
  if (write && !policy.model?.enabled)
    return { label: "sessions.memoryOrganizerOff", description: "sessions.memoryOrganizerHint", tone: "active" };
  if (!write) {
    const recall = source.recall ?? policy.recall;
    return {
      label: recall ? "sessions.memoryInspectorRecallOnly" : "sessions.memoryInspectorOff",
      description: policy.model?.enabled ? "sessions.memoryInspectorOffHint" : "sessions.memoryOrganizerHint",
      tone: recall ? "active" : undefined,
    };
  }
  if (pending) return { label: "sessions.memoryInspectorPending", tone: "active" };
  if (view.contributed) return { label: "sessions.memoryInspectorOn", tone: "active" };
  return {
    label: "sessions.memoryInspectorEmpty",
    description: backfill.availability === "boundaryUnavailable" ? "sessions.memoryBackfillBoundary" : undefined,
    tone: "active",
  };
}

export function managedMemoryControls(view: MemorySessionSummary, write: boolean, pending: boolean): Controls {
  const { source, backfill } = view;
  const disabled = !source.paused && !write;
  const history = write && !source.paused && !pending && !view.contributed && backfill.availability === "available";
  return {
    ...managedStatus(view, write, pending),
    counts: { contributions: view.contributed, recalls: view.recalled },
    main: disabled
      ? enableButton
      : history
        ? { label: "sessions.memoryBackfill", icon: "clock", action: "memory-history" }
        : viewButton,
    secondary: disabled
      ? view.contributed || view.recalled
        ? viewButton
        : undefined
      : source.paused
        ? resumeButton
        : pauseButton,
    settings: { label: "sessions.memorySettings", icon: "slidersHorizontal", action: "memory-settings" },
  };
}

export class SessionMemoryControlView {
  private readonly elements;
  readonly main: HTMLButtonElement;
  readonly secondary: HTMLButtonElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly t: Translate,
  ) {
    this.elements = {
      status: host.querySelector<HTMLElement>("[data-memory-control-status]")!,
      hint: host.querySelector<HTMLElement>("[data-memory-control-hint]")!,
      counts: host.querySelector<HTMLElement>("[data-memory-control-counts]")!,
      contributed: host.querySelector<HTMLElement>("[data-memory-contributed]")!,
      recalled: host.querySelector<HTMLElement>("[data-memory-recalled]")!,
      manual: host.querySelector<HTMLElement>("[data-memory-manual-count]")!,
      settings: host.querySelector<HTMLButtonElement>("[data-memory-control-settings]")!,
    };
    const wrapper = document.createElement("div");
    setMessageHtml(wrapper, historyChoice(t));
    this.elements.hint.after(wrapper.firstElementChild!);
    this.main = host.querySelector<HTMLButtonElement>("[data-memory-control-main]")!;
    this.secondary = host.querySelector<HTMLButtonElement>("[data-memory-control-button]")!;
  }

  history(enabled: boolean, native: boolean, task?: MemoryBackfillTask | null) {
    const field = this.host.querySelector<HTMLElement>("[data-history-choice]")!;
    const select = field.querySelector("select")!;
    field.hidden = !enabled;
    select.disabled = false;
    const hint = this.elements.hint;
    const showHint = () => {
      if (enabled) {
        hint.hidden = false;
        localizeText(
          hint,
          select.value
            ? native
              ? "sessions.memoryNativeRange"
              : "sessions.memoryBackfillHint"
            : "sessions.memoryNativeStartsNow",
          undefined,
          this.t,
        );
      }
    };
    select.onchange = showHint;
    if (!enabled) select.value = "";
    if (enabled) showHint();
    else if (task) {
      hint.hidden = false;
      hint.textContent = backfillStatus(task, this.t);
    }
  }

  setVisible(visible: boolean) {
    this.host.querySelector<HTMLSelectElement>("[data-history-choice] select")!.value = "";
    this.host.hidden = !visible;
  }

  render(controls: Controls) {
    this.host.querySelector<HTMLElement>("[data-history-choice]")!.hidden = true;
    const { status, hint, manual, settings } = this.elements;
    localizeText(status, controls.label, undefined, this.t);
    status.dataset.tone = controls.tone ?? "";
    hint.hidden = !controls.description;
    if (controls.description) localizeText(hint, controls.description, undefined, this.t);
    manual.hidden = controls.manualCount === undefined;
    if (controls.manualCount !== undefined)
      localizeText(manual, "sessions.memoryManualCount", { count: controls.manualCount }, this.t);
    this.counts(controls.counts);
    this.button(this.main, controls.main);
    this.button(this.secondary, controls.secondary);
    this.button(settings, controls.settings);
  }

  error(error: unknown, retry: () => void) {
    this.render({ label: "harness.errorUnavailable", main: { label: "common.retry", icon: "refreshCw" } });
    if (error instanceof Error) this.elements.status.textContent = error.message;
    this.main.onclick = retry;
  }

  private counts(value: Controls["counts"]) {
    const { counts, contributed, recalled } = this.elements;
    counts.hidden = !value;
    if (!value) return;
    const format = new Intl.NumberFormat(document.documentElement.lang);
    contributed.textContent = format.format(value.contributions);
    recalled.parentElement!.hidden = value.recalls === undefined;
    recalled.textContent = value.recalls === undefined ? "" : format.format(value.recalls);
  }

  private button(element: HTMLButtonElement, button?: Button) {
    element.onclick = null;
    delete element.dataset.sessionAction;
    element.removeAttribute("aria-busy");
    element.hidden = !button;
    if (!button) return;
    const { label, icon, action } = button;
    element.disabled = false;
    if (action) element.dataset.sessionAction = action;
    localizeAttribute(element, "aria-label", label, undefined, this.t);
    localizeAttribute(element, "title", label, undefined, this.t);
    const opening = element === this.elements.settings ? '<span class="sr-only">' : "<span>";
    setMessageHtml(element, codexIcon(icon) + opening + messageHtml(label, {}, this.t) + "</span>");
  }
}
