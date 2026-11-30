import { setTimeout as delay } from "node:timers/promises";
import { BotError, botTaskInput, type BotTask } from "../shared/bots/contracts.js";
import {
  CliError,
  cliServer,
  cliText,
  assistantCode,
  assistantKey,
  type CliErrorCode,
} from "../shared/cli/contracts.js";
import { isRecord } from "../shared/records.js";
import type { CliProfiles } from "./profiles.js";

export const assistantOperations = {
  "assistants auth setup": ["base-url", "assistant", "api-key-stdin"],
  "assistants tasks submit": ["base-url", "assistant", "input", "request-id"],
  "assistants tasks status": ["base-url", "assistant", "id"],
  "assistants tasks result": ["base-url", "assistant", "id"],
  "assistants tasks wait": ["base-url", "assistant", "id", "seconds"],
  "assistants tasks cancel": ["base-url", "assistant", "id"],
} as const;
export type AssistantOperation = keyof typeof assistantOperations;

const failureReasons = new Set(["callbackInFlight", "invalidState", "idempotencyConflict", "botDisabled"]);
const settledStates = new Set(["finished", "suspended", "canceled", "error"]);
const settledStatuses = new Set([
  "kept",
  "discarded",
  "review",
  "suspended",
  "callback_failed",
  "callback_unknown",
  "canceled",
  "completed",
]);

export class AssistantApiError extends CliError {
  constructor(
    code: CliErrorCode,
    status: number,
    readonly reason?: string,
  ) {
    super(code, status);
  }
}

class AssistantClient {
  constructor(
    readonly server: string,
    readonly assistant: string,
    private readonly key: string,
    private readonly transport: typeof fetch,
  ) {}

  async request(options: { path?: string; body?: unknown; requestId?: string; signal: AbortSignal }) {
    let response: Response;
    try {
      response = await this.transport(
        this.server + "/api/v1/bots/" + this.assistant + "/tasks" + (options.path ?? ""),
        {
          method: options.body !== undefined ? "POST" : "GET",
          headers: {
            authorization: "Bearer " + this.key,
            ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
            ...(options.requestId ? { "idempotency-key": options.requestId } : {}),
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          credentials: "omit",
          redirect: "error",
          signal: options.signal,
        },
      );
    } catch {
      throw new CliError("unavailable", 503);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new CliError("unavailable", 503);
    let body: unknown;
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4 * 1024 * 1024) throw new CliError("limit", 413);
        chunks.push(value);
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error instanceof CliError ? error : new CliError("unavailable", 503);
    } finally {
      reader.releaseLock();
    }
    if (!isRecord(body)) throw new CliError("unavailable", 503);
    if (!response.ok) {
      const reason = isRecord(body.error) && typeof body.error.code === "string" ? body.error.code : "";
      // Earlier servers already authenticate the Bot and scope before rejecting this read-only probe.
      if (
        options.path === undefined &&
        options.body === undefined &&
        response.status === 405 &&
        reason === "methodNotAllowed"
      )
        return { assistant: this.assistant, verified: true };
      const code: CliErrorCode =
        (
          {
            400: "invalidInput",
            401: "authenticationRequired",
            403: "forbidden",
            404: "notFound",
            409: "conflict",
            413: "limit",
            429: "limit",
          } as Record<number, CliErrorCode>
        )[response.status] ?? "unavailable";
      throw new AssistantApiError(code, response.status, failureReasons.has(reason) ? reason : undefined);
    }
    return body;
  }
}

function taskId(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
    throw new CliError("invalidInput");
  return value;
}

function safeTask(body: Record<string, unknown>, id?: string) {
  if (!isRecord(body.task) || typeof body.task.id !== "string" || (id && id !== body.task.id))
    throw new CliError("unavailable", 503);
  const {
    id: taskId,
    externalTaskId,
    status,
    state,
    callbackStatus,
    decision,
    decisionLabel,
    reason,
    review,
    failure,
    createdAt,
    updatedAt,
  } = body.task as unknown as BotTask;
  return {
    id: taskId,
    externalTaskId,
    status,
    state,
    callbackStatus,
    decision,
    decisionLabel,
    reason,
    review,
    failure,
    createdAt,
    updatedAt,
  };
}
function operationalRequestId(value: unknown) {
  const id = cliText(value, 160);
  if (!/^[a-zA-Z0-9._:-]+$/.test(id)) throw new CliError("invalidInput");
  return id;
}

export async function runAssistantOperation(options: {
  command: AssistantOperation;
  flags: Record<string, string | boolean>;
  profiles: CliProfiles;
  profile: string;
  timeoutMs: number;
  readSecret(): Promise<string>;
  readInput(file: string): Promise<unknown>;
  transport?: typeof fetch;
  environmentKey?: string;
}) {
  const { command, flags, profiles, profile, timeoutMs } = options,
    transport = options.transport ?? fetch;
  if (command === "assistants auth setup") {
    if (flags["api-key-stdin"] !== true) throw new CliError("invalidInput");
    const server = cliServer(flags["base-url"]);
    const assistant = assistantCode(flags.assistant);
    const key = assistantKey(await options.readSecret());
    await new AssistantClient(server, assistant, key, transport).request({ signal: AbortSignal.timeout(timeoutMs) });
    await profiles.saveAssistant(profile, { server, assistant, key });
    return { schema: 1, data: { profile, server, assistant, verified: true } };
  }

  const environmentKey = options.environmentKey ?? process.env.PANDA_ASSISTANT_API_KEY;
  const saved = flags["base-url"] === undefined ? await profiles.assistant(profile) : undefined;
  const server = flags["base-url"] === undefined ? saved!.server : cliServer(flags["base-url"]);
  const assistant = assistantCode(flags.assistant ?? saved?.assistant);
  if (saved && assistant !== saved.assistant) throw new CliError("conflict", 409);
  const key = assistantKey(environmentKey ?? saved?.key);
  const client = new AssistantClient(server, assistant, key, transport);
  const response = (data: unknown) => ({ schema: 1, data });

  if (command === "assistants tasks submit") {
    if (typeof flags.input !== "string") throw new CliError("invalidInput");
    const requestId = operationalRequestId(flags["request-id"]);
    let input;
    try {
      input = botTaskInput(await options.readInput(flags.input));
    } catch (error) {
      if (error instanceof BotError || error instanceof SyntaxError) throw new CliError("invalidInput");
      throw error;
    }
    const result = await client.request({ body: input, requestId, signal: AbortSignal.timeout(timeoutMs) });
    return response({ task: safeTask(result), duplicate: result.duplicate === true, requestId });
  }

  const id = taskId(flags.id);
  const path = "/" + id;
  if (command === "assistants tasks cancel") {
    const body = await client.request({ path: path + "/cancel", body: {}, signal: AbortSignal.timeout(timeoutMs) });
    return response({ task: safeTask(body, id) });
  }

  const read = async (ms: number) => safeTask(await client.request({ path, signal: AbortSignal.timeout(ms) }), id);
  if (command === "assistants tasks wait") {
    const seconds = flags.seconds === undefined ? 20 : Number(flags.seconds);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 55) throw new CliError("invalidInput");
    const deadline = performance.now() + Math.min(timeoutMs, seconds * 1000);
    let previous;
    for (;;) {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0 && previous) return response({ task: previous, waitTimedOut: true });
      const task = await read(Math.max(remaining, 1));
      if (task.state ? settledStates.has(task.state) : settledStatuses.has(task.status))
        return response({ task, waitTimedOut: false });
      previous = task;
      await delay(Math.min(1000, Math.max(0, deadline - performance.now())));
    }
  }
  const task = await read(timeoutMs);
  if (command === "assistants tasks status") return response({ task });
  const { state, status, callbackStatus, decision, decisionLabel, reason, review } = task;
  return response({ id, state, status, callbackStatus, decision, decisionLabel, result: reason, review });
}
