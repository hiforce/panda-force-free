import type { DataView } from "../../shared/data-view.js";
import type { FileChange } from "../../shared/engine/types.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import type { IdentityPort } from "../contracts/shell-ports.js";
import { findElement, requireElement } from "../core/dom.js";
import { localizeText, messageHtml, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { activityText } from "../../shared/activity-text.js";
import { parseUnifiedDiff, unifiedDiffFromFileChanges } from "../../shared/codex-review.js";
import { commandText, summarizeActivity } from "../../shared/engine/codex-activity.js";
import { codexIcon } from "../core/codex-icons.js";
import { renderDiffLine } from "./diff-line.js";
import { renderAssistantMarkdown, renderItemImages } from "./deferred-markdown.js";
import { setConversationContent } from "./content.js";
import { isCommandExploration, type ActivityItem } from "./activity-presentation.js";

type ActivityData = ReturnType<typeof summarizeActivity>;

interface ActivityOutputOptions {
  escapeHtml(value: unknown): string;
  shortPath(value: string): string;
  imageCwd: IdentityPort["imageCwd"];
}

interface CommandFooter {
  label: "" | MessageId;
  icon: string;
  values?: { code: number };
}

// Output bodies are independent of activity grouping, expansion and session state.
export function activityOutput(item: ActivityItem) {
  if (item.type === "reasoning") return activityText(item.summary) || activityText(item.content);
  if (item.type === "plan" && item.plan?.length)
    return item.plan
      .map(({ step, status }) => (status === "completed" ? "✓ " : status === "inProgress" ? "→ " : "○ ") + step)
      .join("\n");
  const raw = item.output;
  const output = item.aggregatedOutput ?? (isRecord(raw) ? raw.aggregatedOutput : undefined) ?? raw;
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return output.join("\n");
  return (
    activityText(item.content) ||
    (item.result ? JSON.stringify(item.result, null, 2) : "") ||
    ((item.type === "mcpToolCall" || item.type === "dynamicToolCall") && item.tool !== item.kind && item.tool !== "tool"
      ? item.tool || ""
      : "")
  );
}
export function isExplorationActivity(item: ActivityItem, data = summarizeActivity(item)) {
  return isCommandExploration(item, data);
}

export function createActivityOutputRenderer({ escapeHtml, shortPath, imageCwd }: ActivityOutputOptions) {
  const reviewLineHtml = (line: Parameters<typeof renderDiffLine>[0]) => renderDiffLine(line, escapeHtml);
  const icons = { check: codexIcon("check") };
  function commandExitCode(item: ActivityItem) {
    const raw = item.output;
    return item.exitCode ?? (isRecord(raw) && typeof raw.exitCode === "number" ? raw.exitCode : undefined);
  }
  function commandFooter(item: ActivityItem, data: ActivityData): CommandFooter {
    if (data.active) return { label: "", icon: "" };
    if (item.executionStatus === "interrupted" || item.status === "interrupted" || item.status === "cancelled")
      return { label: "sessions.stopped", icon: "" };
    const exitCode = commandExitCode(item);
    if (data.tone === "error")
      return {
        label: exitCode == null ? "common.failed" : "common.exitCode",
        values: exitCode == null ? undefined : { code: exitCode },
        icon: "",
      };
    return { label: "common.success", icon: icons.check };
  }
  function renderCommandShell(out: HTMLElement, item: ActivityItem, data: ActivityData) {
    if (out.dataset.outputKind !== "command") {
      out.dataset.outputKind = "command";
      out.className = "activity-output command-shell-wrap";
      setMessageHtml(
        out,
        '<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>',
      );
    }
    const output = activityOutput(item),
      pre = requireElement(".command-shell-output pre", out),
      footer = commandFooter(item, data);
    setOpaqueText(findElement(".command-shell-command code", out), commandText(item));
    if (output || data.active) setOpaqueText(pre, output);
    else localizeText(pre, "common.noOutput");
    pre.classList.toggle("empty", !output);
    setMessageHtml(
      findElement(".command-shell-footer", out),
      `${footer.icon}${footer.label ? messageHtml(footer.label, footer.values) : ""}`,
    );
  }
  function inlineFileChangeDiff(change: DataView<FileChange>) {
    const raw = unifiedDiffFromFileChanges([change]),
      review = parseUnifiedDiff(raw);
    if (!review.hasChanges) {
      const diff = change.diff || change.unified_diff || "";
      return diff ? `<pre>${escapeHtml(diff)}</pre>` : "";
    }
    return `<div class="file-change-inline-diff">${review.files.flatMap((file) => file.hunks.map((hunk) => `<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join("")}</div></div>`)).join("")}</div>`;
  }
  function renderFileChangeOutput(out: HTMLElement, item: ActivityItem, data: ActivityData) {
    out.dataset.outputKind = "file-change";
    out.className = "activity-output file-change-output";
    const changes = item.changes || [],
      legacy = activityOutput(item);
    if (!changes.length) {
      setMessageHtml(
        out,
        `<div class="file-change-progress ${data.active ? "loading-shimmer" : ""}">${legacy ? escapeHtml(legacy) : messageHtml(data.active ? "common.waitingPatch" : "common.noPatchDetails")}</div>`,
      );
      return;
    }
    setMessageHtml(
      out,
      changes
        .map((change) => {
          const path = change.path || change.filePath || "Changed file",
            kind = typeof change.kind === "string" ? change.kind : change.kind?.type || "update";
          return `<section class="file-change-output-item"><div class="file-change-output-head">${codexIcon("fileDiff")}<span>${escapeHtml(shortPath(path))}</span><small>${escapeHtml(kind)}</small></div>${inlineFileChangeDiff(change)}</section>`;
        })
        .join(""),
    );
  }
  function renderActivityOutput(out: HTMLElement, item: ActivityItem, data: ActivityData) {
    if (item.type === "imageView") {
      out.dataset.outputKind = "image";
      out.className = "activity-output activity-image-output";
      setConversationContent(
        out,
        renderItemImages(item, {
          cwd: imageCwd(item),
          className: "activity-image-grid",
          thumbnail: true,
        }) ||
          `<div class="message-image-unavailable" data-i18n-ui>${messageHtml("common.imageUnavailable" satisfies MessageId)}</div>`,
      );
      return;
    }
    if (item.type === "commandExecution" && data.category === "command") {
      renderCommandShell(out, item, data);
      return;
    }
    if (item.type === "fileChange") {
      renderFileChangeOutput(out, item, data);
      return;
    }
    if (item.type === "reasoning") {
      const text = activityOutput(item);
      out.dataset.outputKind = "reasoning";
      out.className = "activity-output reasoning-output message-text";
      setMessageHtml(out, text ? renderAssistantMarkdown(text, { cwd: imageCwd(item) }) : "");
      return;
    }
    out.dataset.outputKind = "plain";
    out.className = "activity-output";
    setOpaqueText(out, isExplorationActivity(item, data) ? "" : activityOutput(item) || "");
  }
  return renderActivityOutput;
}
