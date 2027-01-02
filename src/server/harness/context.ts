import { buildHandoff, type HistoryMessage, type HistoryWindow, type Handoff } from "../../ai-core/index.js";
import type { HarnessActivity, HarnessHistoryEvent, HarnessMessage } from "../../shared/harness/contracts.js";
import { visibleHarnessText } from "../../shared/harness/text.js";

export interface HarnessHandoffToolSummary {
  kind: HarnessActivity["kind"];
  label: string;
  status: HarnessMessage["status"];
}

export type HarnessHandoff = Handoff<HarnessHandoffToolSummary>;
const utf8 = (value: string, bytes: number) =>
  new TextDecoder().decode(Buffer.from(value).subarray(0, Math.max(0, bytes)), { stream: true });

function summarizeToolActivity(message: HistoryMessage<HarnessActivity>): HarnessHandoffToolSummary | null {
  const activity = message.activity;
  if (!activity) return null;
  if (activity.kind === "tool")
    return {
      kind: "tool",
      label: activity.server ? `${activity.server}/${activity.name}` : activity.name,
      status: message.status,
    };
  if (activity.kind === "command")
    return { kind: "command", label: utf8(activity.command, 160), status: message.status };
  if (activity.kind === "files")
    return { kind: "files", label: utf8(activity.paths.slice(0, 4).join(", "), 160), status: message.status };
  return null;
}

export function handoffContext(events: readonly HarnessHistoryEvent[], input: HistoryWindow): HarnessHandoff {
  return buildHandoff(events, input, visibleHarnessText, summarizeToolActivity);
}
