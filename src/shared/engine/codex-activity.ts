import type { DataView } from "../data-view.js";
import type { EngineItem } from "./types.js";
import type { MessageId } from "../i18n/messages.js";

export const CODEX_MOTION = Object.freeze({
  shimmer: Object.freeze({ durationMs: 2000, steps: 48, from: "-100%", to: "250%" }),
  approvalEnter: null,
  accordion: Object.freeze({ durationMs: 300, easing: "cubic-bezier(.19,1,.22,1)" }),
});

function shellWords(command = "") {
  return (
    String(command)
      .match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+/g)
      ?.map((word) => word.replace(/^(['"])(.*)\1$/, "$2")) || []
  );
}

function hasShellControl(command = "") {
  let quote: "'" | '"' | null = null;
  const value = String(command);
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\" && quote !== "'") {
      index++;
      continue;
    }
    if (char === "'" || char === '"') {
      if (quote === char) quote = null;
      else if (quote == null) quote = char;
      continue;
    }
    if (quote !== "'" && (char === "`" || (char === "$" && value[index + 1] === "("))) return true;
    if (quote == null && ";&|<>\n\r".includes(char)) return true;
  }
  return false;
}

interface ExplorationActivity {
  category: "read" | "search" | "list";
  detail: string;
  activeLabel: string;
  activeLabelKey: MessageId;
  completedLabel: string;
  completedLabelKey: MessageId;
  animation: string;
}

function explorationCommand(command = ""): ExplorationActivity | null {
  if (hasShellControl(command)) return null;
  const words = shellWords(command);
  const name = words[0]?.split("/").at(-1) || "";
  const hasOption = (options: readonly string[]) =>
    words.some((word) => options.some((option) => word === option || word.startsWith(`${option}=`)));
  if (
    name === "find" &&
    hasOption(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"])
  )
    return null;
  if (name === "fd" && hasOption(["-x", "-X", "--exec", "--exec-batch"])) return null;
  if (["cat", "head", "tail", "bat", "less"].includes(name)) {
    const target = [...words.slice(1)].reverse().find((word) => !word.startsWith("-")) || "file";
    return {
      category: "read",
      detail: target,
      activeLabel: "Reading",
      activeLabelKey: "common.reading",
      completedLabel: "Read",
      completedLabelKey: "common.read",
      animation: "local-context",
    };
  }
  if (["rg", "grep", "ag", "ack"].includes(name)) {
    const values = words.slice(1).filter((word) => !word.startsWith("-"));
    const query = values[0];
    return {
      category: "search",
      detail: query ? `for ${query}` : "files",
      activeLabel: "Searching",
      activeLabelKey: "common.searching",
      completedLabel: "Searched",
      completedLabelKey: "common.searched",
      animation: "searching",
    };
  }
  if (["ls", "find", "fd"].includes(name)) {
    const target = words.slice(1).find((word) => !word.startsWith("-")) || "files";
    return {
      category: "list",
      detail: target === "files" ? "files" : `files in ${target}`,
      activeLabel: "Listing",
      activeLabelKey: "common.listing",
      completedLabel: "Listed",
      completedLabelKey: "common.listed",
      animation: "local-context",
    };
  }
  return null;
}

interface ActivitySummary {
  label: string;
  labelKey: MessageId;
  detail: string;
  category?: string;
  animation: string;
  active: boolean;
  tone: "active" | "error" | "success";
}

type ActivityItem = Pick<
  DataView<EngineItem>,
  | "type"
  | "status"
  | "imagePaths"
  | "path"
  | "command"
  | "commandActions"
  | "changes"
  | "receiverThreadIds"
  | "tool"
  | "plan"
  | "prompt"
  | "kind"
  | "agentPath"
  | "agentThreadId"
  | "query"
>;

export function commandText(item: Pick<ActivityItem, "command" | "commandActions">) {
  return (
    item.command ||
    (item.commandActions || [])
      .map((action) => action?.command)
      .filter(Boolean)
      .join("\n")
  );
}

const sideTaskLabels: Readonly<Record<string, readonly [string, string, MessageId, MessageId]>> = {
  spawnAgent: ["Starting side task", "Started side task", "common.startingSideTask", "common.startedSideTask"],
  sendInput: [
    "Sending input to side task",
    "Sent input to side task",
    "common.sendingInputToSideTask",
    "common.sentInputToSideTask",
  ],
  resumeAgent: ["Resuming side task", "Resumed side task", "common.resumingSideTask", "common.resumedSideTask"],
  wait: ["Waiting for side tasks", "Waited for side tasks", "common.waitingForSideTasks", "common.waitedForSideTasks"],
  closeAgent: ["Closing side task", "Closed side task", "common.closingSideTask", "common.closedSideTask"],
};

export function summarizeActivity(item: Partial<ActivityItem>): ActivitySummary {
  const status = item.status || "completed";
  const active = status === "inProgress" || status === "running" || status === "pendingInit";
  const failed = ["failed", "declined", "errored", "interrupted", "cancelled", "canceled"].includes(status);
  if (item.type === "plan" && item.plan?.length) {
    const current =
      item.plan.find((row) => row.status === "inProgress") ?? item.plan.find((row) => row.status === "pending");
    const count = item.plan.filter((row) => row.status === "completed").length;
    return {
      label: "Plan",
      labelKey: "common.plan",
      category: "plan",
      animation: "local-context",
      detail: [count + "/" + item.plan.length, current?.step].filter(Boolean).join(" · "),
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "mcpToolCall" && !failed) {
    // ACP titles describe the action. Never treat a display title as a shell command or a file path.
    const detail = item.tool === item.kind ? "" : item.tool || "";
    const tone = active ? "active" : "success";
    switch (item.kind) {
      case "read":
        return {
          label: active ? "Reading" : "Read",
          labelKey: active ? "common.reading" : "common.read",
          category: "read",
          animation: "local-context",
          detail,
          active,
          tone,
        };
      case "search":
        return {
          label: active ? "Searching" : "Searched",
          labelKey: active ? "common.searching" : "common.searched",
          category: "search",
          animation: "searching",
          detail,
          active,
          tone,
        };
      case "execute":
        return {
          label: active ? "Running command" : "Ran command",
          labelKey: active ? "common.runningCommand" : "common.ranCommand",
          category: "command",
          animation: "run-command",
          detail,
          active,
          tone,
        };
      case "edit":
        return {
          label: active ? "Editing files" : "Edited files",
          labelKey: active ? "common.editingFiles" : "common.editedFiles",
          category: "edit",
          animation: "edit-files",
          detail,
          active,
          tone,
        };
    }
  }
  if (item.type === "imageView") {
    const paths = item.imagePaths?.length ? item.imagePaths : item.path ? [item.path] : [];
    const source = paths[0] ?? "";
    const detail = source.startsWith("/api/images/engine?")
      ? (new URLSearchParams(source.slice(source.indexOf("?") + 1)).get("name") ?? "")
      : source;
    const count = paths.length;
    return {
      label: active ? "Viewing images" : failed ? "Image view failed" : count === 1 ? "Viewed image" : "Viewed images",
      labelKey: active
        ? "common.viewingImages"
        : failed
          ? "common.imageViewFailed"
          : count === 1
            ? "common.viewedImage"
            : "common.viewedImages",
      detail: count === 1 ? detail : count ? `${count} images` : "",
      category: "image",
      animation: "local-context",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "commandExecution") {
    const command = commandText(item);
    const exploration = explorationCommand(command);
    if (exploration && !failed)
      return {
        label: active ? exploration.activeLabel : exploration.completedLabel,
        labelKey: active ? exploration.activeLabelKey : exploration.completedLabelKey,
        detail: exploration.detail,
        category: exploration.category,
        animation: exploration.animation,
        active,
        tone: active ? "active" : "success",
      };
    return {
      label: active ? "Running command" : failed ? "Command failed" : "Ran command",
      labelKey: active ? "common.runningCommand" : failed ? "common.commandFailed" : "common.ranCommand",
      detail: command || "",
      category: "command",
      animation: "run-command",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "fileChange") {
    const count = item.changes?.length || 0;
    return {
      label: active ? "Editing files" : failed ? "File edit failed" : count === 1 ? "Edited a file" : "Edited files",
      labelKey: active
        ? "common.editingFiles"
        : failed
          ? "common.fileEditFailed"
          : count === 1
            ? "common.editedAFile"
            : "common.editedFiles",
      detail: (item.changes || [])
        .map((change) => change.path || change.filePath)
        .filter(Boolean)
        .join(", "),
      animation: "edit-files",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "collabAgentToolCall") {
    const receivers = item.receiverThreadIds || [];
    const count = receivers.length;
    const tool = item.tool || "";
    const [activeLabel, completedLabel, activeLabelKey, completedLabelKey] = Object.hasOwn(sideTaskLabels, tool)
      ? sideTaskLabels[tool]
      : (["Updating side task", "Updated side task", "common.updatingSideTask", "common.updatedSideTask"] as const);
    return {
      label: active ? activeLabel : failed ? "Side task failed" : completedLabel,
      labelKey: active ? activeLabelKey : failed ? "common.sideTaskFailed" : completedLabelKey,
      detail: item.prompt || (count ? `${count} side task${count === 1 ? "" : "s"}` : ""),
      category: "side-task",
      animation: "local-context",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  }
  if (item.type === "subAgentActivity")
    return {
      label:
        item.kind === "interrupted"
          ? "Side task interrupted"
          : item.kind === "interacted"
            ? "Side task active"
            : "Side task started",
      labelKey:
        item.kind === "interrupted"
          ? "common.sideTaskInterrupted"
          : item.kind === "interacted"
            ? "common.sideTaskActive"
            : "common.sideTaskStarted",
      detail: item.agentPath || item.agentThreadId || "",
      category: "side-task",
      animation: "local-context",
      active: item.kind !== "interrupted" && active,
      tone: item.kind === "interrupted" ? "error" : active ? "active" : "success",
    };
  if (item.type === "webSearch")
    return {
      label: active ? "Searching the web" : failed ? "Search failed" : "Searched the web",
      labelKey: active ? "common.searchingTheWeb" : failed ? "common.searchFailed" : "common.searchedTheWeb",
      detail: item.query || "",
      animation: "searching",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  if (item.type === "reasoning")
    return {
      label: active ? "Thinking" : "Thought",
      labelKey: active ? "common.thinking" : "common.thought",
      detail: "",
      animation: "local-context",
      active,
      tone: failed ? "error" : active ? "active" : "success",
    };
  return {
    label: active ? "Working" : failed ? "Tool failed" : "Completed",
    labelKey: active ? "common.working" : failed ? "common.toolFailed" : "sessions.completed",
    detail: item.tool || item.type || "",
    animation: "local-context",
    active,
    tone: failed ? "error" : active ? "active" : "success",
  };
}
