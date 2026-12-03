import { createHash, randomUUID } from "node:crypto";
import { botTaskActions } from "../../shared/bots/actions.js";
import { BotError, type BotConfig, type BotTask, type BotTaskInput } from "../../shared/bots/contracts.js";
import { botTaskView } from "../../shared/bots/task-state.js";
import { stableJson } from "../../shared/stable-json.js";

export function assertBotTaskCallbackHosts(input: BotTaskInput, callbackHosts: readonly string[]) {
  for (const { callback } of botTaskActions({ input })) {
    if (callback && !callbackHosts.includes(new URL(callback.url).hostname))
      throw new BotError("callbackHostDenied", 403);
  }
}

export function botTaskFingerprint(input: BotTaskInput) {
  return createHash("sha256").update(stableJson(input)).digest("hex");
}

export function replayBotTask(previous: { status: string; fingerprint: string; data: string }, fingerprint: string) {
  if (previous.status === "deleted") throw new BotError("taskDeleted", 409);
  if (previous.fingerprint !== fingerprint) throw new BotError("idempotencyConflict", 409);
  return { task: botTaskView(JSON.parse(previous.data) as BotTask), duplicate: true };
}

export function newQueuedBotTask(bot: Pick<BotConfig, "owner" | "id">, input: BotTaskInput): BotTask {
  return {
    id: randomUUID(),
    owner: bot.owner,
    botId: bot.id,
    externalTaskId: input.externalTaskId,
    ...(input.title ? { title: input.title } : {}),
    status: "queued",
    input,
    decision: null,
    reason: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sessionId: null,
    runId: null,
  };
}
