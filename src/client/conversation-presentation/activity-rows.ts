import { activityOutput } from "./activity-output.js";
import { closestElement, findElement } from "../core/dom.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { commandText, summarizeActivity } from "../../shared/engine/codex-activity.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { storage } from "../core/storage.js";
import {
  activityIconName,
  activityRowPresentation,
  isToolActivity,
  type ActivityItem,
} from "./activity-presentation.js";

type ActivityData = ReturnType<typeof summarizeActivity>;

/** Keeps item DOM, expansion and localized output separate from timeline grouping. */
export function createActivityRowRenderer({
  thread,
  escapeHtml,
  shortPath,
  renderActivityOutput,
}: {
  thread(): string | undefined;
  escapeHtml(value: unknown): string;
  shortPath(value: string): string;
  renderActivityOutput(out: HTMLElement, item: ActivityItem, data: ActivityData): void;
}) {
  const icons = { chevron: codexIcon("chevronRight", "activity-chevron") };
  function activityItemExpansionKey(row: HTMLElement) {
    const threadId = thread(),
      turnId = closestElement("[data-turn-id]", row)?.dataset.turnId,
      itemId = row.dataset.itemId;
    return threadId && turnId && itemId ? `panda-force-activity-item:${threadId}:${turnId}:${itemId}` : null;
  }
  function savedActivityItemExpansion(row: HTMLElement) {
    const key = activityItemExpansionKey(row),
      saved = key && storage.get(key);
    return saved === "open" ? true : saved === "closed" ? false : null;
  }
  function setActivityExpanded(row: HTMLElement, expanded: boolean, persist = false) {
    row.classList.toggle("expanded", expanded);
    row.setAttribute("aria-expanded", String(expanded));
    if (persist) {
      const key = activityItemExpansionKey(row);
      if (key) storage.set(key, expanded ? "open" : "closed");
    }
  }
  function motionIcon(name: string) {
    return `<span class="activity-motion" data-animation="${name}"></span>`;
  }
  function mountMotion(row: HTMLElement) {
    // Use an inspectable CSS animation rather than redistributed desktop assets.
    const holder = findElement(".activity-motion", row);
    if (holder) setMessageHtml(holder, codexIcon("loaderCircle", "motion-fallback"));
  }
  function commandRowMessage(
    item: ActivityItem,
    data: ActivityData,
    expanded: boolean,
  ): [MessageId, Record<string, unknown>] {
    if (data.active) return [data.labelKey, {}];
    const interrupted =
      item.executionStatus === "interrupted" || ["interrupted", "cancelled"].includes(item.status ?? "");
    const command = commandText(item);
    return expanded || !command
      ? [interrupted ? "common.stoppedCommandLabel" : "common.ranCommand", {}]
      : [interrupted ? "common.stoppedCommandWithCommand" : "common.ranCommandWithCommand", { command }];
  }
  function updateCommandRowSummary(
    row: HTMLElement,
    item: ActivityItem,
    data: ActivityData,
    expanded = row.classList.contains("expanded"),
  ) {
    const summary = findElement(".activity-name", row);
    if (summary) localizeText(summary, ...commandRowMessage(item, data, expanded));
  }
  return function renderActivityRow(box: HTMLElement, id: string, item: ActivityItem) {
    const data = summarizeActivity(item);
    let row = findElement(`[data-item-id="${CSS.escape(id)}"]`, box);
    if (!row) {
      row = document.createElement("div");
      row.className = "activity-item entering";
      row.dataset.itemId = id;
      box.append(row);
      const out = document.createElement("div");
      out.className = "activity-output";
      box.append(out);
    }
    const { imageView, reasoning, command, fileChange, expanded, hidden, expandable, streamingReasoning } =
      activityRowPresentation(
        item,
        data,
        {
          wasActive: row.dataset.activityWasActive === "true",
          initial: !row.dataset.expansionInitialized,
          open: row.classList.contains("expanded"),
          saved: savedActivityItemExpansion(row),
        },
        () => activityOutput(item),
      );
    row.dataset.expansionInitialized = "true";
    row.dataset.activityWasActive = String(data.active);
    row.className = `activity-item ${command ? "command-activity " : ""}${reasoning ? "reasoning-activity " : ""}${imageView ? "image-activity " : ""}${fileChange ? "file-change-activity " : ""}${data.active ? "active" : "settled"} ${data.tone}`;
    const tool = isToolActivity(item) || data.category === "plan";
    row.classList.toggle("tool-activity", tool);
    if (tool) {
      const detail = data.detail === "tool" ? "" : shortPath(data.detail);
      const icon = codexIcon(activityIconName(item, data) || "wrench");
      const label = command ? messageHtml(...commandRowMessage(item, data, expanded)) : messageHtml(data.labelKey);
      const preview = !command && detail ? ` <span class="activity-detail">${escapeHtml(detail)}</span>` : "";
      setMessageHtml(
        row,
        `<span class="activity-command-icon activity-motion">${icon}</span><div class="activity-copy"><div class="activity-name${data.active ? " loading-shimmer" : ""}"><span class="activity-label">${label}</span>${preview}</div></div>${expandable ? `<span class="activity-command-chevron">${icons.chevron}</span>` : ""}`,
      );
    } else if (reasoning) {
      setMessageHtml(
        row,
        `<div class="activity-copy"><div class="activity-name ${data.active ? "loading-shimmer" : ""}">${messageHtml(data.labelKey)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`,
      );
    } else {
      const detail = shortPath(data.detail || "");
      setMessageHtml(
        row,
        `${motionIcon(data.animation)}<div class="activity-copy"><div class="activity-name ${data.active ? "loading-shimmer" : ""}"><span class="activity-label">${messageHtml(data.labelKey)}</span>${detail ? ` <span class="activity-detail">${escapeHtml(detail)}</span>` : ""}</div></div><span class="activity-result">${fileChange ? icons.chevron : ""}</span>`,
      );
    }
    const out = row.nextElementSibling;
    row.hidden = hidden;
    if (out instanceof HTMLElement) {
      out.hidden = row.hidden;
      renderActivityOutput(out, item, data);
    }
    if (streamingReasoning) {
      row.removeAttribute("role");
      row.removeAttribute("aria-expanded");
      row.tabIndex = -1;
      row.classList.add("expanded");
    } else if (expandable) {
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      setActivityExpanded(row, expanded);
    } else {
      row.removeAttribute("role");
      row.removeAttribute("aria-expanded");
      row.tabIndex = -1;
      row.classList.remove("expanded");
    }
    row.onclick = expandable
      ? () => {
          const next = !row.classList.contains("expanded");
          setActivityExpanded(row, next, true);
          if (command) updateCommandRowSummary(row, item, data, next);
        }
      : null;
    row.onkeydown = expandable
      ? (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            row.click();
          }
        }
      : null;
    if (!reasoning && !tool) {
      if (data.active) mountMotion(row);
      else {
        const holder = findElement(".activity-motion", row);
        const icon = activityIconName(item, data);
        if (holder) setMessageHtml(holder, icon ? codexIcon(icon) : "");
      }
    }
  };
}
