import { randomUUID } from "node:crypto";
import type { BotTask } from "../../shared/bots/contracts.js";
import { botCallbackStatus } from "../../shared/bots/task-state.js";

export const botExecutionLeaseMs = 30_000;
export const botExecutionBackoffMs = 300_000;
export const botExecutionBackoffReason = "modelRateLimited";

export function startBotExecution(task: BotTask, now: number) {
  task.status = "running";
  task.updatedAt = now;
  return randomUUID();
}

export function stampBotExecution(task: BotTask, now: number) {
  task.updatedAt = now;
  task.callbackStatus = botCallbackStatus(task);
}

export function deferredBotExecution(task: BotTask, now: number): BotTask {
  const next: BotTask = { ...task, status: "queued", decision: null, reason: botExecutionBackoffReason };
  delete next.failure;
  stampBotExecution(next, now);
  return next;
}
