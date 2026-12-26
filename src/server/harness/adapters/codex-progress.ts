import { PlanProgress } from "./plan-progress.js";
import { isRecord } from "../../../shared/records.js";
import type { HarnessActivity } from "../../../shared/harness/contracts.js";
import type { HarnessAgentEvent } from "../ports.js";

type Progress = Extract<HarnessAgentEvent, { type: "progress" }>;
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Translate the engine's display items without keeping raw reasoning or vendor envelopes. */
export class CodexProgress {
  private readonly plans = new PlanProgress();
  private readonly activities = new Map<string, HarnessActivity>();
  private readonly finalDeltas = new Set<string>();
  private pending?: { event: Progress; commit: (event: HarnessAgentEvent) => void };
  private timer?: ReturnType<typeof setTimeout>;

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const pending = this.pending;
    this.pending = undefined;
    if (pending) pending.commit(pending.event);
  }

  enqueue(event: HarnessAgentEvent, commit: (event: HarnessAgentEvent) => void) {
    if (event.type !== "progress" || event.status !== "running" || !event.delta) {
      this.flush();
      commit(event);
      return;
    }
    if (this.pending?.event.id !== event.id) this.flush();
    if (this.pending) this.pending.event.delta = (this.pending.event.delta ?? "") + event.delta;
    else this.pending = { event: { ...event }, commit };
    if ((this.pending.event.delta?.length ?? 0) >= 8192) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 100);
  }

  read(method: string | undefined, params: Record<string, unknown>): HarnessAgentEvent | undefined {
    if (method === "turn/plan/updated") return this.plans.read(params.plan);
    if (method === "item/agentMessage/delta") {
      const id = text(params.itemId),
        delta = text(params.delta);
      const activity = this.activities.get(id);
      if (activity?.kind === "commentary") return { type: "progress", id, activity, status: "running", delta };
      this.finalDeltas.add(id);
      if (delta) return { type: "text", text: delta };
    }
    if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/summaryPartAdded") {
      const id = text(params.itemId);
      if (!id) return;
      const activity = { kind: "reasoning" } as const;
      this.activities.set(id, activity);
      return { type: "progress", id, activity, status: "running", delta: text(params.delta) };
    }
    if (method === "item/reasoning/textDelta") {
      const id = text(params.itemId);
      if (!id || this.activities.has(id)) return;
      const activity = { kind: "reasoning" } as const;
      this.activities.set(id, activity);
      return { type: "progress", id, activity, status: "running" };
    }
    if (method === "item/commandExecution/outputDelta") {
      const id = text(params.itemId),
        activity = this.activities.get(id);
      if (activity?.kind === "command")
        return { type: "progress", id, activity, status: "running", delta: text(params.delta) };
    }
    if (method !== "item/started" && method !== "item/completed") return;
    const item = params.item;
    if (!isRecord(item) || typeof item.id !== "string") return;
    const id = item.id;
    if (item.type === "agentMessage" && item.phase !== "commentary") {
      if (method === "item/completed" && !this.finalDeltas.has(id) && typeof item.text === "string")
        return { type: "text", text: item.text };
      return;
    }
    const detail = this.describe(item);
    if (!detail) return;
    this.activities.set(id, detail.activity);
    return {
      type: "progress",
      id,
      ...detail,
      status:
        method === "item/started"
          ? "running"
          : ["failed", "declined", "interrupted"].includes(text(item.status))
            ? "error"
            : "complete",
    };
  }

  private describe(item: Record<string, unknown>): Pick<Progress, "activity" | "finalText"> | undefined {
    switch (item.type) {
      case "reasoning":
        return {
          activity: { kind: "reasoning" },
          finalText: Array.isArray(item.summary)
            ? item.summary.filter((segment) => typeof segment === "string").join("\n\n")
            : text(item.summary),
        };
      case "agentMessage":
        return { activity: { kind: "commentary" }, finalText: text(item.text) };
      case "commandExecution":
        return {
          activity: {
            kind: "command",
            command: text(item.command).slice(0, 8192),
            ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
          },
          finalText: text(item.aggregatedOutput),
        };
      case "fileChange":
        return {
          activity: {
            kind: "files",
            paths: Array.isArray(item.changes)
              ? item.changes
                  .filter(isRecord)
                  .slice(0, 64)
                  .map(({ path }) => text(path).slice(0, 1024))
                  .filter(Boolean)
              : [],
          },
        };
      case "mcpToolCall":
      case "dynamicToolCall":
      case "webSearch":
        return {
          activity: {
            kind: "tool",
            name: text(item.tool || item.query || item.type).slice(0, 512),
            ...(typeof item.server === "string" ? { server: item.server.slice(0, 512) } : {}),
          },
        };
    }
  }
}
