import { orderedPromptParts } from "../../../ai-core/index.js";
import { memoryTool, callMemoryTool } from "../memory-tool.js";
import { HarnessActivityDeadline } from "./turn-idle-timeout.js";
import type { ContextOccupancyObservation } from "../../../shared/harness/context-budget.js";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { bridgeErrorCode, NO_ACTIVE_TURN, THREAD_NOT_FOUND } from "../../../shared/bridge-errors.js";
import { isRecord } from "../../../shared/records.js";
import type { EngineDriver, EngineEvent } from "../../../shared/engine/contracts.js";
import type { TokenUsage } from "../../../shared/engine/types.js";
import { tokenUsage } from "../../../shared/engine/usage.js";
import type {
  HarnessAgent,
  HarnessAgentEvent,
  HarnessNativeSession,
  HarnessPrompt,
  HarnessPromptResult,
  HarnessSteering,
} from "../ports.js";
import { CodexProgress } from "./codex-progress.js";
import { CodexSessionSetup } from "./codex-session.js";
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");
function nativeInput(input: Pick<HarnessPrompt, "text" | "attachments" | "visualEvidence">) {
  const result: Array<
    { type: "text"; text: string } | { type: "localImage"; path: string } | { type: "image"; url: string }
  > = [];
  for (const part of orderedPromptParts(input)) {
    if (part.type === "text") {
      if (part.text) result.push({ type: "text", text: part.text });
    } else if (part.type === "image") result.push({ type: "localImage", path: part.attachment.path });
    else if (part.type === "file") result.push({ type: "text", text: `Attached file: ${part.attachment.path}` });
    else result.push({ type: "image", url: `data:${part.image.mimeType};base64,${part.image.base64}` });
  }
  return result;
}
interface CodexTurnContext {
  usage: TokenUsage | null;
  compacted: boolean;
}

function observeCodexContextEvent(
  method: string | undefined,
  params: Record<string, unknown>,
  context: CodexTurnContext,
): boolean {
  if (method === "thread/tokenUsage/updated") {
    const parsed = tokenUsage(params.tokenUsage);
    if (parsed) context.usage = parsed;
    return true;
  }
  if (
    method === "thread/compacted" ||
    (method === "item/completed" && record(params.item).type === "contextCompaction")
  ) {
    context.compacted = true;
    // Compaction invalidates any earlier pre-compaction last-call snapshot until a post-compaction update arrives.
    if (context.usage) context.usage = { ...context.usage, last: undefined };
    return true;
  }
  return false;
}

function codexPromptResult(stopReason: "complete" | "cancelled", turn: CodexTurnContext): HarnessPromptResult {
  const last = turn.usage?.last;
  const occupiedTokens =
    last?.totalTokens ??
    (last?.inputTokens !== undefined || last?.outputTokens !== undefined
      ? (last.inputTokens ?? 0) + (last.outputTokens ?? 0)
      : undefined);
  const contextWindow = turn.usage?.modelContextWindow;
  const context: ContextOccupancyObservation | undefined =
    occupiedTokens !== undefined
      ? {
          source: "provider",
          occupiedTokens,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(turn.compacted ? { compacted: true } : {}),
        }
      : contextWindow !== undefined || turn.compacted
        ? {
            source: "unknown",
            ...(contextWindow !== undefined ? { contextWindow } : {}),
            ...(turn.compacted ? { compacted: true } : {}),
          }
        : undefined;
  return { stopReason, ...(context ? { context } : {}) };
}

/** Adapts the existing Codex driver without creating or stopping the application's shared daemon. */
export class CodexHarnessAgent implements HarnessAgent {
  private unsubscribe: (() => void) | null = null;
  private lookup?: HarnessPrompt["memoryLookup"];
  private emitter: ((event: HarnessAgentEvent) => Promise<void>) | null = null;
  private completion: {
    resolve(value: HarnessPromptResult): void;
    reject(error: unknown): void;
  } | null = null;
  private notifications: Promise<void> = Promise.resolve();
  private turnId: string | null = null;
  private turnDeadline?: HarnessActivityDeadline;
  private cancelled = false;
  private turnEnded = false;
  private progress = new CodexProgress();
  private terminal: "complete" | "cancelled" | null = null;
  private turnContext: CodexTurnContext = { usage: null, compacted: false };
  private readonly permissions = new Set<string>();
  constructor(
    private readonly setup: CodexSessionSetup,
    private readonly disposeDriver?: () => void | Promise<void>,
  ) {
    this.unsubscribe = setup.driver.subscribe((event) => this.event(event));
  }
  initialize() {
    return this.setup.initialize();
  }
  create(cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.setup.create(cwd, options);
  }
  load(id: string, cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.setup.load(id, cwd, options);
  }
  private approval(
    event: Extract<EngineEvent, { kind: "approval" }>,
    emit: (event: HarnessAgentEvent) => Promise<void>,
  ) {
    const envelope = event.envelope,
      params = envelope.params ?? {};
    this.progress.flush();
    if (
      envelope.method === "item/tool/call" &&
      params.tool === memoryTool.name &&
      this.lookup &&
      params.namespace == null
    ) {
      const reply = (success: boolean, value: string) =>
        this.setup.driver.respond(event.envelope.id, { success, contentItems: [{ type: "inputText", text: value }] });
      const lookup = this.lookup;
      this.notifications = this.notifications.then(async () => {
        try {
          if (this.cancelled) throw new Error();
          const result = await callMemoryTool(lookup, params.arguments);
          reply(true, result);
        } catch {
          reply(false, "Memory lookup unavailable");
        }
      });
      return;
    }
    const id = String(event.envelope.id),
      model = event.envelope.surface?.kind === "approval" ? event.envelope.surface.model : null;
    if (!model) {
      this.setup.driver.respond(event.envelope.id, undefined, { code: -32601, message: "Interaction unavailable" });
      return;
    }
    this.permissions.add(id);
    this.notifications = this.notifications.then(() =>
      emit({
        type: "permission",
        id,
        title: model.title,
        options: (["primary", "deny", "leading", "scoped"] as const)
          .filter((key) => !!model[key])
          .map((key) => ({
            id: key,
            name: model[key]!.label,
            kind: key === "deny" ? "reject_once" : key === "primary" ? "allow_once" : "allow_always",
          })),
      }),
    );
  }
  private event(event: EngineEvent) {
    if (event.kind === "disconnected") {
      this.progress.flush();
      this.completion?.reject(new HarnessError("deliveryUncertain", 409));
      return;
    }
    if (event.kind !== "notification" && event.kind !== "approval") return;
    const envelope = event.envelope,
      params = envelope.params ?? {};
    if (!this.emitter || !this.setup.session || params.threadId !== this.setup.session.id) return;
    const emit = this.emitter;
    if (event.kind === "approval") {
      return this.approval(event, emit);
    } else if (observeCodexContextEvent(envelope.method, params, this.turnContext)) {
      return;
    } else if (envelope.method === "turn/started") {
      this.turnId = text(record(params.turn).id);
      if (this.cancelled) void this.cancel(this.setup.session).catch(() => {});
      this.notifications = this.notifications.then(() => emit({ type: "activity" }));
    } else if (envelope.method === "turn/completed") {
      this.turnEnded = true;
      this.progress.flush();
      const completion = this.completion,
        turn = record(params.turn);
      this.notifications = this.notifications.then(() => {
        if (turn.status === "completed") {
          this.terminal = "complete";
          completion?.resolve(codexPromptResult("complete", this.turnContext));
        } else if (turn.status === "interrupted") {
          this.terminal = "cancelled";
          completion?.resolve(codexPromptResult("cancelled", this.turnContext));
        } else completion?.reject(new HarnessError("deliveryUncertain", 409));
      });
    } else {
      if (this.turnId && typeof params.turnId === "string" && params.turnId !== this.turnId) return;
      const progress = this.progress.read(envelope.method, params);
      if (progress)
        this.progress.enqueue(progress, (update) => {
          this.notifications = this.notifications.then(() => emit(update));
          void this.notifications.catch((error) => this.completion?.reject(error));
        });
    }
    this.notifications.catch((error) => this.completion?.reject(error));
  }
  async prompt(session: HarnessNativeSession, input: HarnessPrompt, emit: (event: HarnessAgentEvent) => Promise<void>) {
    if (this.setup.fixedConnectorModel && input.model && input.model !== this.setup.fixedConnectorModel)
      throw new HarnessError("invalidInput");
    if (this.emitter || session.id !== this.setup.session?.id) throw new HarnessError("busy", 409);
    if (this.cancelled) return { stopReason: "cancelled" as const };
    this.terminal = null;
    this.turnEnded = false;
    this.turnContext = { usage: null, compacted: false };
    this.progress = new CodexProgress();
    const done = new Promise<HarnessPromptResult>((resolve, reject) => {
      this.completion = { resolve, reject };
    });
    void done.catch(() => {});
    const deadline = (this.turnDeadline = new HarnessActivityDeadline(() =>
      this.completion?.reject(new HarnessError("timeout", 504)),
    ));
    this.lookup = input.memoryLookup;
    this.emitter = (event) => {
      if (event.type !== "text" || event.text.length > 0) deadline.touch();
      return emit(event);
    };
    try {
      if (input.beforeDispatch) await input.beforeDispatch();
      if (this.cancelled) return { stopReason: "cancelled" as const };
      const result = record(
        await this.setup.driver.execute("input.start", {
          threadId: session.id,
          input: nativeInput(input),
          ...(this.setup.fixedConnectorModel || input.model
            ? { model: this.setup.fixedConnectorModel || input.model }
            : {}),
          ...(input.effort ? { effort: input.effort } : {}),
          approvalPolicy: this.setup.permissionMode === "full-access" ? "never" : "on-request",
          approvalsReviewer: "user",
          sandboxPolicy:
            this.setup.permissionMode === "full-access"
              ? { type: "dangerFullAccess" }
              : {
                  type: "workspaceWrite",
                  writableRoots: [session.cwd],
                  networkAccess: false,
                  excludeTmpdirEnvVar: false,
                  excludeSlashTmp: false,
                },
        }),
      );
      this.turnId ||= text(record(result.turn).id);
      if (this.cancelled && this.turnId) await this.cancel(session);
      return await done;
    } catch (error) {
      await this.notifications;
      if (this.terminal) return codexPromptResult(this.terminal, this.turnContext);
      throw error;
    } finally {
      deadline.dispose();
      this.turnDeadline = undefined;
      this.progress.flush();
      this.completion = null;
      this.emitter = null;
      this.lookup = undefined;
      this.turnId = null;
    }
  }
  readonly steering: HarnessSteering = {
    ready: () => this.canSteer(),
    send: (session, input) => this.steer(session, input),
  };
  private canSteer() {
    return Boolean(this.emitter && this.turnId && !this.cancelled && !this.turnEnded);
  }
  private async steer(session: HarnessNativeSession, input: Pick<HarnessPrompt, "text" | "attachments">) {
    if (session.id !== this.setup.session?.id || !this.canSteer()) throw new HarnessPromptError("busy", false, 409);
    try {
      await this.setup.driver.execute("input.steer", {
        threadId: session.id,
        expectedTurnId: this.turnId,
        input: nativeInput(input),
      });
    } catch (error) {
      const code = bridgeErrorCode(error);
      if (
        code === NO_ACTIVE_TURN ||
        code === THREAD_NOT_FOUND ||
        (error instanceof Error && /^expected (?:active )?turn/i.test(error.message))
      )
        throw new HarnessPromptError("busy", false, 409);
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
  }
  async cancel(session: HarnessNativeSession) {
    this.cancelled = true;
    if (session.id !== this.setup.session?.id) throw new HarnessError("notFound", 404);
    if (this.turnId) await this.setup.driver.execute("input.interrupt", { threadId: session.id, turnId: this.turnId });
  }
  async respondPermission(id: string, optionId: string | null) {
    if (!this.permissions.has(id) || (optionId && !["primary", "deny", "leading", "scoped"].includes(optionId)))
      throw new HarnessError("invalidInput");
    this.setup.driver.respond(id, { choiceId: optionId ?? "cancel" });
    this.permissions.delete(id);
    this.turnDeadline?.touch();
  }
  async close() {
    for (const id of this.permissions) {
      try {
        this.setup.driver.respond(id, { choiceId: "cancel" });
      } catch {}
    }
    this.permissions.clear();
    if (this.emitter && this.setup.session) {
      try {
        await this.cancel(this.setup.session);
      } catch {}
    }
    this.completion?.reject(new HarnessError("deliveryUncertain", 409));
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.disposeDriver?.();
  }
}

export function createCodexHarnessAgent(
  driver: EngineDriver,
  disposeDriver?: () => void | Promise<void>,
  persistent = false,
  fixedConnectorModel?: string,
) {
  return new CodexHarnessAgent(new CodexSessionSetup(driver, persistent, fixedConnectorModel), disposeDriver);
}
