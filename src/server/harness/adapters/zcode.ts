import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { allowsHarnessOutputWrite } from "../workspaces.js";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { isRecord } from "../../../shared/records.js";
import { addTokenCounts, tokenUsage } from "../../../shared/engine/usage.js";
import type { TokenCount } from "../../../shared/engine/types.js";
import type {
  HarnessAgent,
  HarnessAgentEvent,
  HarnessAgentInfo,
  HarnessApplicationPolicy,
  HarnessNativeSession,
  HarnessPrompt,
  HarnessSteering,
  HarnessSteeringInput,
} from "../ports.js";
import { HarnessStdioTransport, HarnessTransportError, type HarnessStdioOptions } from "./stdio.js";

const record = (value: unknown) => (isRecord(value) ? value : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");
const activeMode = (snapshot: Record<string, unknown>) =>
  text(record(record(snapshot.settings).permission).mode) || text(record(snapshot.session).mode);
function acceptedInput(ack: Record<string, unknown>, commandId: string) {
  const result = record(ack.result);
  return (
    ack.commandId === commandId &&
    (ack.status === "accepted" || ack.status === "duplicate") &&
    result.type === "inputAccepted" &&
    result.inputId === commandId &&
    ["guide", "queue", "startNow"].includes(text(result.delivery))
  );
}
const rejectedInput = (ack: Record<string, unknown>) => ["rejected", "stale", "noop"].includes(text(ack.status));

type Result = { stopReason: "complete" | "cancelled"; usage?: TokenCount };
type Turn = {
  inputId: string;
  v4: boolean;
  nativeId?: string;
  emitted: boolean;
  result?: Result;
  usage?: TokenCount;
  guides: Map<string, { observed: boolean }>;
  emit(event: HarnessAgentEvent): Promise<void>;
  resolve(value: Result): void;
  reject(error: unknown): void;
};

/** The pinned Linux CLI exposes these compatibility methods alongside the desktop V4 projection. */
export class ZCodeHarnessAgent implements HarnessAgent {
  private readonly transport: HarnessStdioTransport;
  private readonly info: HarnessAgentInfo;
  private discovery?: Promise<HarnessAgentInfo>;
  private session?: HarnessNativeSession;
  private turn?: Turn;
  private guideSupported = false;
  private cancelled = false;
  readonly steering: HarnessSteering = {
    ready: () => this.guideSupported && !this.cancelled && !!this.turn?.nativeId && !this.turn.result,
    send: (session, input) => this.guide(session, input),
  };
  private closing?: Promise<void>;
  private readonly approvals = new Map<string, { choices: Map<string, string>; finish(decision: string): void }>();

  constructor(
    private readonly options: (
      Pick<HarnessStdioOptions, "command" | "cwd" | "env"> | { socketPath: string; cwd: string }
    ) & {
      providerId: string;
      model: string;
      efforts?: string[];
      defaultEffort?: string;
      application?: HarnessApplicationPolicy;
      cleanup?(): Promise<void>;
    },
  ) {
    this.info = {
      capabilities: {
        text: true,
        imageInput: false,
        fileInput: false,
        tools: true,
        permissions: true,
        permissionModes: ["ask", "full-access"],
        load: true,
        models: true,
        imageGeneration: "unknown",
      },
      models: [
        {
          id: options.model,
          name: options.model,
          isDefault: true,
          defaultEffort: options.defaultEffort,
          efforts: (options.efforts ?? []).map((id) => ({ id, name: id })),
        },
      ],
      currentModel: options.model,
      commands: [],
    };
    this.transport = new HarnessStdioTransport({
      ...("socketPath" in options ? options : { ...options, args: ["app-server", "--stdio"] }),
      protocol: "zcode",
      onNotification: (method, params) => this.notification(method, params),
      onRequest: (method, params) => this.request(method, params),
      onDisconnect: (error) => this.turn?.reject(error),
    });
  }

  private selection(effort = this.options.defaultEffort) {
    return {
      providerId: this.options.providerId,
      modelId: this.options.model,
      ...(effort ? { options: { reasoningLevel: effort } } : {}),
    };
  }

  initialize() {
    return (this.discovery ??= this.transport.request("runtime/capabilities").then(async (value) => {
      if (record(value).sessionWorkspaceRouting !== true) throw new HarnessError("invalidProtocol", 503);
      this.info.protocol = "zcode-app-server/session-workspace";
      if (!this.options.application) {
        const commandId = randomUUID();
        const reply = record(
          await this.transport
            .request("v4/commands/query", { commands: [{ sessionId: null, commandId }], clock: true }, 3000)
            .catch(() => null),
        );
        this.guideSupported = !!text(record(reply.clock).instanceId);
      }
      return this.info;
    }));
  }

  private async open(cwd: string, id?: string, permissionMode: HarnessPermissionMode = "ask") {
    const application = this.options.application;
    if (
      permissionMode !== "ask" &&
      permissionMode !== "full-access" &&
      !(application && permissionMode === "always-approve")
    )
      throw new HarnessError("capabilityUnavailable", 409);
    if (application && (id || permissionMode === "full-access")) throw new HarnessError("capabilityUnavailable", 409);
    if (resolve(cwd) !== resolve(this.options.cwd)) throw new HarnessError("workspaceUnavailable", 409);
    await this.initialize();
    const workspace = { workspacePath: cwd, workspaceKey: cwd };
    const model = this.selection();
    const tools = application?.toolNames?.map((name) => `mcp__${application.mcpServer.name}__${name}`) ?? [];
    if (application?.nativeOutput) tools.push("Write");
    const result = record(
      await (id
        ? this.transport.request("session/resume", { sessionId: id, workspace })
        : this.transport.request("session/create", {
            workspace,
            model,
            mode: "build",
            persistence: this.guideSupported ? "deferred" : "immediate",
            titleGenerationEnabled: false,
            ...(application
              ? {
                  mcpServers:
                    application.scope === "project-memory" ? [] : [{ ...application.mcpServer, alwaysLoad: true }],
                  // A nonempty list keeps discovery sessions closed to native tools as well.
                  toolAllowlist: tools.length ? tools : ["pandaforce_no_tools"],
                }
              : {}),
          })),
    );
    const native = record(result.session),
      sessionId = text(native.sessionId);
    const nativeCwd = text(record(native.workspace).workspacePath);
    if (!sessionId || (id && sessionId !== id)) throw new HarnessError("invalidProtocol", 503);
    if (!nativeCwd || resolve(nativeCwd) !== resolve(cwd)) throw new HarnessError("workspaceUnavailable", 409);
    // ZCode can restore a session in build mode even if the previous process confirmed full access.
    const mode = permissionMode === "full-access" ? "yolo" : "build";
    if (activeMode(result) !== mode) {
      const result = record(await this.transport.request("session/setMode", { sessionId, mode }));
      const applied = record(result.session);
      if (applied.sessionId !== sessionId || activeMode(result) !== mode)
        throw new HarnessError("capabilityUnavailable", 409);
    }
    await this.transport.request("session/subscribe", { sessionId, deliveryKind: "desktop-continuous" });
    this.session = { id: sessionId, cwd, info: this.info };
    return this.session;
  }

  create(cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.open(cwd, undefined, options?.permissionMode);
  }

  load(id: string, cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.open(cwd, id, options?.permissionMode);
  }

  private async notification(method: string, params: Record<string, unknown>) {
    const turn = this.turn;
    if (method !== "session/event" || !turn || params.sessionId !== this.session?.id) return;
    const payload = record(params.payload);
    const inputId = text(payload.inputId);
    if (params.type === "turn.steerQueued") {
      const guide = turn.guides.get(inputId);
      if (guide) guide.observed = true;
      return;
    }
    if (params.type === "turn.steerDrained" || params.type === "turn.steerDiscarded") {
      this.settleQueuedGuides(turn, params.type, payload);
      return;
    }
    if (params.type === "turn.started") {
      const guide = turn.guides.get(inputId);
      const nativeId = text(params.turnId);
      if (!nativeId || (guide && this.cancelled) || (turn.nativeId && !turn.result)) return;
      if (!guide && (turn.nativeId || inputId !== turn.inputId)) return;
      if (guide) {
        guide.observed = true;
        turn.guides.delete(inputId);
        turn.inputId = inputId;
      }
      turn.nativeId = nativeId;
      turn.result = undefined;
      turn.emitted = false;
      await turn.emit({ type: "activity" });
      return;
    }
    if (!turn.nativeId || turn.result || params.turnId !== turn.nativeId || (inputId && inputId !== turn.inputId))
      return;
    if (params.type === "model.streaming") {
      if (payload.kind === "reasoning_delta" && text(payload.delta)) await turn.emit({ type: "activity" });
      else if (payload.kind === "text_delta" && typeof payload.delta === "string") {
        turn.emitted = true;
        await turn.emit({ type: "text", text: payload.delta });
      }
    } else if (params.type === "tool.updated") {
      await this.toolUpdate(turn, payload);
    } else if (params.type === "turn.completed") {
      if (payload.resultType !== "success" && payload.resultType !== "cancelled") {
        turn.reject(new HarnessError("deliveryUncertain", 409));
        return;
      }
      if (!turn.emitted && typeof payload.response === "string" && payload.response)
        await turn.emit({ type: "text", text: payload.response });
      const reported = record(payload.usage);
      const usage =
        reported.source === "provider"
          ? tokenUsage({
              total: {
                ...reported,
                cachedInputTokens: reported.cacheReadTokens,
                cacheWriteInputTokens: reported.cacheWriteTokens,
                reasoningOutputTokens: reported.reasoningTokens,
              },
            })?.total
          : undefined;
      if (usage) turn.usage = addTokenCounts(turn.usage, usage);
      turn.result = { stopReason: payload.resultType === "cancelled" ? "cancelled" : "complete", usage: turn.usage };
      this.finishTurnWhenSettled(turn);
    } else if (params.type === "turn.failed") turn.reject(new HarnessError("deliveryUncertain", 409));
  }

  private settleQueuedGuides(turn: Turn, type: string, payload: Record<string, unknown>) {
    if ((type === "turn.steerDiscarded" && payload.reason === "promoted") || !Array.isArray(payload.pendingInputIds))
      return;
    // Native queue delivery may create a product turn inside the same runtime turn.
    const pendingIds = new Set(payload.pendingInputIds);
    for (const [commandId, guide] of turn.guides) {
      if (pendingIds.has(`queue_${commandId}`)) {
        guide.observed = true;
        turn.guides.delete(commandId);
      }
    }
    this.finishTurnWhenSettled(turn);
  }

  private finishTurnWhenSettled(turn: Turn) {
    // A guide can become a native follow-up round. Keep receiving its events until it settles.
    if (turn.result && (!turn.guides.size || this.cancelled || turn.result.stopReason === "cancelled"))
      turn.resolve(this.cancelled ? { ...turn.result, stopReason: "cancelled" } : turn.result);
  }

  private async v4Command(
    session: HarnessNativeSession,
    commandId: string,
    type: "sendText" | "stop",
    payload: Record<string, unknown>,
  ) {
    return record(
      await this.transport.request(
        "v4/command",
        {
          commandId,
          clientId: "pandaforce",
          sessionId: session.id,
          workspace: { workspacePath: session.cwd, workspaceKey: session.cwd },
          type,
          issuedAt: Date.now(),
          payload,
        },
        20000,
      ),
    );
  }

  private async guide(session: HarnessNativeSession, input: HarnessSteeringInput) {
    const turn = this.turn;
    if (!turn || session.id !== this.session?.id || !this.steering.ready())
      throw new HarnessPromptError("busy", false, 409);
    if (input.attachments.length) throw new HarnessPromptError("capabilityUnavailable", false, 409);
    const commandId = randomUUID();
    const guide = { observed: false };
    turn.guides.set(commandId, guide);
    try {
      const ack = await this.v4Command(session, commandId, "sendText", {
        text: input.text,
        requestedDelivery: "guide",
      });
      if (acceptedInput(ack, commandId) || guide.observed) return;
      if (ack.commandId === commandId && rejectedInput(ack)) throw new HarnessPromptError("busy", false, 409);
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    } catch (error) {
      // The native queue/start event can establish acceptance even if the RPC receipt was lost.
      if (guide.observed) return;
      turn.guides.delete(commandId);
      this.finishTurnWhenSettled(turn);
      if (error instanceof HarnessPromptError) throw error;
      if (error instanceof HarnessTransportError) {
        if (error.nativeCode === -32601) {
          this.guideSupported = false;
          throw new HarnessPromptError("capabilityUnavailable", false, 409);
        }
        if (error.nativeCode === -32602) throw new HarnessPromptError("invalidInput", false, 409);
        if (!error.dispatched) throw new HarnessPromptError(error.code, false, 409);
      }
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
  }

  private async toolUpdate(turn: Turn, payload: Record<string, unknown>) {
    if (payload.kind === "batch" && Array.isArray(payload.toolCallIds)) {
      const ids = payload.toolCallIds;
      const status =
        payload.successCount === ids.length ? "complete" : payload.errorCount === ids.length ? "error" : null;
      if (status) for (const id of ids) if (text(id)) await turn.emit({ type: "tool", id, name: "tool", status });
      return;
    }
    const id = text(payload.toolCallId);
    if (!id) return;
    const name = text(payload.toolName).slice(0, 120) || "tool";
    if (payload.kind === "scheduled" || payload.kind === "started")
      await turn.emit({ type: "tool", id, name, status: "running" });
    else if (payload.kind === "result" || payload.kind === "error")
      await turn.emit({ type: "tool", id, name, status: payload.kind === "result" ? "complete" : "error" });
  }

  private async request(method: string, params: Record<string, unknown>) {
    if (method === "session/requestRuntimePreferences")
      return this.options.application
        ? { nativeSearchEnhancementsEnabled: false, memoryEnabled: false, toolSearchMode: "off" }
        : { nativeSearchEnhancementsEnabled: false };
    if (method !== "interaction/requestPermission") throw new HarnessError("capabilityUnavailable");
    if (!this.turn || this.cancelled || params.sessionId !== this.session?.id || this.approvals.size >= 16)
      return { decision: "deny" };
    if (this.options.application?.nativeOutput && params.toolName === "Write") {
      const permitted = await allowsHarnessOutputWrite(this.options.cwd, record(params.input).file_path);
      const once =
        Array.isArray(params.options) &&
        params.options.some((value) => {
          const option = record(value);
          return option.kind === "allow_once" && record(option.response).decision === "allow";
        });
      return { decision: permitted && once ? "allow" : "deny" };
    }
    const id = text(params.requestId),
      choices = new Map<string, string>();
    if (!id || this.approvals.has(id)) return { decision: "deny" };
    const options = (Array.isArray(params.options) ? params.options : []).flatMap((value) => {
      const option = record(value),
        optionId = text(option.optionId),
        decision = record(option.response).decision;
      if (decision !== "deny" && (decision !== "allow" || option.kind !== "allow_once")) return [];
      if (!optionId) return [];
      choices.set(optionId, decision);
      return [{ id: optionId, name: text(option.name), kind: decision === "allow" ? "allow_once" : "reject_once" }];
    });
    if (!options.length) return { decision: "deny" };
    const response = new Promise<string>((finish) => this.approvals.set(id, { choices, finish }));
    try {
      await this.turn.emit({ type: "permission", id, title: text(params.reason) || text(params.toolName), options });
      return { decision: await response };
    } finally {
      this.approvals.delete(id);
    }
  }

  async prompt(session: HarnessNativeSession, input: HarnessPrompt, emit: Turn["emit"]) {
    if (this.turn || session.id !== this.session?.id) throw new HarnessPromptError("busy", false, 409);
    if (input.continuation) this.cancelled = false;
    if (
      input.attachments.length ||
      (input.effort && !this.options.efforts?.includes(input.effort)) ||
      (input.model && input.model !== this.options.model)
    )
      throw new HarnessPromptError("capabilityUnavailable", false, 409);
    if (this.cancelled) return { stopReason: "cancelled" as const };
    const done = new Promise<Result>((resolve, reject) => {
      this.turn = {
        inputId: input.operationId,
        v4: this.guideSupported,
        emitted: false,
        guides: new Map(),
        emit,
        resolve,
        reject,
      };
    });
    void done.catch(() => {});
    const timer = setTimeout(() => this.turn?.reject(new HarnessError("timeout", 504)), 30 * 60 * 1000);
    try {
      if (input.beforeDispatch) await input.beforeDispatch();
      if (this.cancelled) return { stopReason: "cancelled" as const };
      if (this.guideSupported) {
        // V4 runs let the CLI advance its own queue after the foreground turn ends.
        const ack = await this.v4Command(session, input.operationId, "sendText", {
          text: input.text,
          modelSelection: this.selection(input.effort ?? undefined),
        });
        if (!acceptedInput(ack, input.operationId)) {
          if (ack.commandId === input.operationId && rejectedInput(ack))
            throw new HarnessPromptError("busy", false, 409);
          throw new HarnessPromptError("deliveryUncertain", true, 409);
        }
      } else {
        const result = record(
          await this.transport.request("session/send", {
            sessionId: session.id,
            content: this.options.application
              ? `${this.options.application.instructions}\n\nTask input (JSON string):\n${JSON.stringify(input.text)}`
              : input.text,
            inputId: input.operationId,
            modelSelection: this.selection(input.effort ?? undefined),
          }),
        );
        if (result.accepted !== true || result.sessionId !== session.id) throw new HarnessError("invalidProtocol", 503);
      }
      return await done;
    } finally {
      clearTimeout(timer);
      this.turn = undefined;
      for (const pending of this.approvals.values()) pending.finish("deny");
    }
  }

  async cancel(session: HarnessNativeSession) {
    if (session.id !== this.session?.id) throw new HarnessError("notFound", 404);
    this.cancelled = true;
    for (const pending of this.approvals.values()) pending.finish("deny");
    const turn = this.turn;
    if (turn) {
      if (turn.v4) {
        try {
          const commandId = randomUUID();
          const ack = await this.v4Command(session, commandId, "stop", {});
          if (ack.commandId !== commandId || !["accepted", "noop"].includes(text(ack.status)))
            throw new HarnessError("deliveryUncertain", 409);
        } catch (error) {
          if (turn.result?.stopReason !== "cancelled") throw error;
        }
      } else await this.transport.request("session/stop", { sessionId: session.id });
      this.finishTurnWhenSettled(turn);
    }
  }

  async respondPermission(id: string, optionId: string | null) {
    const pending = this.approvals.get(id);
    if (!pending) throw new HarnessError("notFound", 404);
    const decision = optionId === null ? "deny" : pending.choices.get(optionId);
    if (!decision) throw new HarnessError("invalidInput");
    this.approvals.delete(id);
    pending.finish(decision);
  }

  close() {
    return (this.closing ??= (async () => {
      for (const pending of this.approvals.values()) pending.finish("deny");
      this.turn?.reject(new HarnessError("deliveryUncertain", 409));
      try {
        await this.transport.close();
      } finally {
        await this.options.cleanup?.();
      }
    })());
  }
}
