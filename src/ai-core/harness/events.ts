import type { TextDelta } from "./stream.js";
export type AgentEvent<Activity, ToolKind extends string> =
  | { type: "activity" }
  | {
      type: "progress";
      id: string;
      activity: Activity;
      status: "running" | "complete" | "error";
      delta?: string;
      finalText?: string;
    }
  | TextDelta
  | {
      type: "tool";
      toolKind?: ToolKind;
      id: string;
      name: string;
      status: "running" | "complete" | "error";
      text?: string;
    }
  | { type: "permission"; id: string; title: string; options: Array<{ id: string; name: string; kind: string }> };
