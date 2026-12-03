import type { ContentPart, EngineItem } from "../../shared/engine/types.js";
import type { StateReader } from "../contracts/ownership.js";
import type { MessagesPort, ViewportPort } from "../contracts/features.js";
import { findElement } from "../core/dom.js";
import { setOpaqueText } from "../i18n/index.js";

interface ActivityPayload {
  itemId: string;
  turnId: string;
  delta?: string;
  stdin?: string;
  changes?: EngineItem["changes"];
  summaryIndex?: number;
  contentIndex?: number;
}

const reasoningFields = new Map<string, "summary" | "content" | null>([
  ["item/reasoning/summaryPartAdded", null],
  ["item/reasoning/summaryTextDelta", "summary"],
  ["item/reasoning/textDelta", "content"],
]);

export function createActivityNotificationHandler(
  state: Pick<StateReader<"notifications">, "activityItems" | "turns">,
  messages: Pick<MessagesPort, "upsertItem">,
  viewport: Pick<ViewportPort, "scrollBottom">,
) {
  function applyTerminalInteraction(p: ActivityPayload) {
    const itemId = String(p.itemId),
      current = state.activityItems.get(p.turnId)?.get(itemId);
    if (current?.type !== "commandExecution") return;
    let buffer = current.terminalInputBuffer || "",
      commands: string[] = [];
    for (const char of String(p.stdin || "")) {
      if (char === "\r" || char === "\n") {
        const command = buffer.trim();
        if (command) commands.push(command);
        buffer = "";
        continue;
      }
      if (char === "\u0003") {
        buffer = "";
        continue;
      }
      if (char === "\b" || char === "\u007f") {
        buffer = buffer.slice(0, -1);
        continue;
      }
      buffer += char;
    }
    const actions = [...(current.commandActions || []), ...commands.map((command) => ({ type: "unknown", command }))];
    messages.upsertItem(
      { ...current, status: "inProgress", terminalInputBuffer: buffer, commandActions: actions },
      p.turnId,
    );
  }
  function reasoning(p: ActivityPayload, field: "summary" | "content" | null) {
    const id = String(p.itemId);
    const current = state.activityItems.get(p.turnId)?.get(id);
    const item =
      current?.type === "reasoning"
        ? { ...current, status: "inProgress" }
        : { id, type: "reasoning", status: "inProgress", summary: [], content: [] };
    if (field) {
      const index = field === "summary" ? (p.summaryIndex ?? 0) : (p.contentIndex ?? 0);
      const old = item[field];
      const parts: Array<ContentPart | string> = Array.isArray(old) ? [...old] : [];
      while (parts.length <= index) parts.push("");
      parts[index] = String(parts[index] || "") + (p.delta || "");
      // Legacy reasoning streams use string parts until the engine publishes the completed item.
      Object.assign(item, { [field]: parts });
    }
    messages.upsertItem(item, p.turnId);
    viewport.scrollBottom();
  }
  return function handleActivity(method: string, p: ActivityPayload) {
    const field = reasoningFields.get(method);
    if (field !== undefined) {
      reasoning(p, field);
      return true;
    }
    if (method === "item/commandExecution/outputDelta") {
      const turn = state.turns.get(p.turnId),
        row = findElement(`[data-item-id="${CSS.escape(p.itemId)}"]`, turn),
        item = state.activityItems.get(p.turnId)?.get(String(p.itemId));
      if (item)
        messages.upsertItem({ ...item, aggregatedOutput: (item.aggregatedOutput || "") + (p.delta || "") }, p.turnId);
      else if (row) {
        const target = findElement(".command-shell-output pre", row.nextElementSibling) || row.nextElementSibling;
        if (!target) return true;
        setOpaqueText(target, (target.classList.contains("empty") ? "" : target.textContent || "") + (p.delta || ""));
        target.classList.remove("empty");
      }
    } else if (method === "item/commandExecution/terminalInteraction") applyTerminalInteraction(p);
    else if (method === "item/fileChange/outputDelta") {
      const itemId = String(p.itemId),
        current = state.activityItems.get(p.turnId)?.get(itemId),
        item =
          current?.type === "fileChange"
            ? { ...current, status: "inProgress" }
            : {
                id: itemId,
                type: "fileChange",
                status: "inProgress",
                changes: [],
              };
      item.aggregatedOutput = (item.aggregatedOutput || "") + (p.delta || "");
      messages.upsertItem(item, p.turnId);
    } else if (method === "item/fileChange/patchUpdated") {
      const itemId = String(p.itemId),
        current = state.activityItems.get(p.turnId)?.get(itemId),
        item =
          current?.type === "fileChange"
            ? { ...current, status: "inProgress", changes: p.changes || [] }
            : {
                id: itemId,
                type: "fileChange",
                status: "inProgress",
                changes: p.changes || [],
              };
      messages.upsertItem(item, p.turnId);
    } else return false;
    return true;
  };
}
