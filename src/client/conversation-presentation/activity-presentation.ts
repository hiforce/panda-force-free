import { summarizeActivity } from "../../shared/engine/codex-activity.js";
import type { DataView } from "../../shared/data-view.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";

export type ActivityItem = DataView<EngineItem>;
const exploration = (category: string | undefined) => ["read", "search", "list"].includes(category ?? "");

export function isToolActivity(item: Pick<ActivityItem, "type">) {
  return item.type === "commandExecution" || item.type === "mcpToolCall" || item.type === "dynamicToolCall";
}

export function isCommandExploration(item: Pick<ActivityItem, "type">, data: { category?: string }) {
  return item.type === "commandExecution" && exploration(data.category);
}

/** A collapsed activity uses the same translated counts and icon priority for each render. */
export function completedActivity(items: readonly ActivityItem[], t: Translate, list: (parts: string[]) => string) {
  const descriptions = items.map((item) => ({ item, data: summarizeActivity(item) }));
  const successful = descriptions.filter(({ data }) => data.tone !== "error");
  const edits = successful
    .filter(({ item }) => item.type === "fileChange")
    .reduce((count, { item }) => count + Math.max(1, item.changes?.length || 0), 0);
  const commands = descriptions.filter(({ data }) => data.category === "command").length;
  const edited = successful.find(({ item }) => item.type === "fileChange");
  const read = successful.find(({ data }) => exploration(data.category));
  const command = successful.find(({ data }) => data.category === "command");
  const web = successful.find(({ item }) => item.type === "webSearch");
  const images = successful.find(({ data }) => data.category === "image");
  const failed = descriptions.find(({ data }) => data.tone === "error");
  const parts: string[] = [];
  const position = () => (parts.length ? "other" : "first");
  if (edits) parts.push(t("common.editedCount", { count: edits, position: position() }));
  if (successful.some(({ data }) => data.category === "edit")) parts.push(t("common.editedFiles"));
  if (read) parts.push(t("common.summaryRead", { position: position() }));
  if (commands) parts.push(t("common.ranCount", { count: commands, position: position() }));
  if (web) parts.push(t("common.summaryWeb", { position: position() }));
  if (images) parts.push(t("common.summaryImages", { position: position() }));
  return {
    primary: (edited ?? read ?? command ?? web ?? images ?? failed ?? descriptions[0])?.item,
    label: parts.length ? list(parts) : t(failed ? "common.activityFailed" : "common.worked"),
  };
}

export function activityIconName(
  item: { type?: string },
  data: { tone?: string; category?: string } = summarizeActivity(item),
) {
  if (item.type === "reasoning") return null;
  if (data.tone === "error") return "triangleAlert";
  if (item.type === "fileChange" || data.category === "edit") return "fileDiff";
  if (data.category === "plan") return "listChecks";
  if (data.category === "image") return "image";
  if (data.category === "read") return "file";
  if (data.category === "search" || item.type === "webSearch") return "search";
  if (data.category === "list") return "list";
  if (data.category === "command") return "terminal";
  return "wrench";
}

export function activityRowPresentation(
  item: ActivityItem,
  data: Pick<ReturnType<typeof summarizeActivity>, "category" | "active">,
  expansion: { wasActive: boolean; initial: boolean; open: boolean; saved: boolean | null },
  output: () => string,
) {
  const imageView = item.type === "imageView";
  const reasoning = item.type === "reasoning";
  const command = item.type === "commandExecution" && data.category === "command";
  const fileChange = item.type === "fileChange";
  const expanded =
    reasoning && (data.active || expansion.wasActive)
      ? data.active
      : (expansion.saved ?? (expansion.initial ? imageView : expansion.open));
  const reasoningOutput = reasoning ? output() : "";
  const expandable =
    imageView ||
    command ||
    fileChange ||
    (reasoning ? !data.active && !!reasoningOutput : !isCommandExploration(item, data) && !!output());
  return {
    imageView,
    reasoning,
    command,
    fileChange,
    expanded,
    expandable,
    hidden: reasoning && !data.active && !reasoningOutput.trim(),
    streamingReasoning: reasoning && data.active && !!reasoningOutput,
  };
}
