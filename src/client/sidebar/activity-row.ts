import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { requireElement } from "../core/dom.js";
import { localizeAttribute, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";

type ActivityTime = number | string | null | undefined;

interface ActivityRowView {
  t: Translate;
  formatAge(timestamp: ActivityTime): string | undefined;
  titleOf(thread: DataView<SessionSummary>): string;
  shortPath(path?: string): string;
}

export function renderThreadActivity(
  row: HTMLElement,
  thread: DataView<SessionSummary> | null,
  meta: HTMLElement | null,
  { error, running, timestamp }: { error: { message: string } | null; running: boolean; timestamp: ActivityTime },
  { t, formatAge, titleOf, shortPath }: ActivityRowView,
) {
  if (!meta || !thread) return;
  const spinner = requireElement(".thread-running", row),
    time = requireElement("time", meta);
  row.dataset.running = String(running);
  row.dataset.error = String(Boolean(error));
  row.classList.toggle("error", Boolean(error));
  spinner.hidden = !running;
  localizeAttribute(spinner, "title", "common.inProgress", undefined, t);
  localizeAttribute(spinner, "aria-label", "common.inProgress", undefined, t);
  const activityDate = timestamp ? new Date(Number(timestamp) * 1000) : null;
  const hasActivity = activityDate !== null && Number.isFinite(activityDate.getTime());
  setOpaqueText(time, hasActivity ? formatAge(timestamp) : "—");
  const label = hasActivity
    ? t("sessions.lastActivityTime", { time: time.textContent || "" })
    : t("sessions.activityTimeUnavailable");
  const errorLabel = error ? t("sessions.taskFailedMessage", { message: error.message }) : "";
  setOpaqueAttribute(time, "title", errorLabel || label);
  time.setAttribute("aria-label", errorLabel || label);
  if (hasActivity) time.dateTime = activityDate.toISOString();
  else time.removeAttribute("datetime");
  setOpaqueAttribute(
    row,
    "title",
    [titleOf(thread), shortPath(thread.cwd), running ? t("common.inProgress") : "", errorLabel, label]
      .filter(Boolean)
      .join(" — "),
  );
}
