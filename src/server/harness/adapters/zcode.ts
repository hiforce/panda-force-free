import { HarnessActivityDeadline } from "./turn-idle-timeout.js";
import { randomUUID } from "node:crypto";
import { allowsNativeOutputWrite } from "../../engines/native-output-files.js";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import type {
  HarnessAgent,
  HarnessNativeSession,
  HarnessPrompt,
  HarnessSteering,
  HarnessSteeringInput,
} from "../ports.js";
import { activeToolPermission } from "./active-tool-permission.js";
import { HarnessStdioTransport, HarnessTransportError } from "./stdio.js";
import { ZCodeSessionSetup, type ZCodeAdapterOptions } from "./zcode-session.js";
import { finishZCodeTurn, receiveZCodeTurnEvent, type ZCodeTurn, type ZCodeTurnResult } from "./zcode-turn-events.js";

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

/** The pinned Linux CLI exposes these compatibility methods alongside the desktop V4 projection. */
export class ZCodeHarnessAgent implements HarnessAgent {
  private readonly transport: HarnessStdioTransport;
  private readonly setup: ZCodeSessionSetup;
  private turn?: ZCodeTurn;
  private turnDeadline?: HarnessActivityDeadline;
  private cancelled = false;
  readonly steering: HarnessSteering = {
    ready: () => this.setup.guideSupported && !this.cancelled && !!this.turn?.nativeId && !this.turn.result,
    send: (session, input) => this.guide(session, input),
  };
  private closing?: Promise<void>;
  private readonly approvals = new Map<string, { choices: Map<string, string>; finish(decision: string): void }>();

  constructor(private readonly options: ZCodeAdapterOptions) {
    this.transport = new HarnessStdioTransport({
      ...("socketPath" in options ? options : { ...options, args: ["app-server", "--stdio"] }),
      protocol: "zcode",
      onNotification: (method, params) => this.notification(method, params),
      onRequest: (method, params) => this.request(method, params),
      onDisconnect: (error) => this.turn?.reject(error),
    });
    this.setup = new ZCodeSessionSetup(this.transport, options);
  }

  initialize() {
    return this.setup.initialize();
  }

  create(cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.setup.open(cwd, undefined, options?.permissionMode);
  }

  load(id: string, cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.setup.open(cwd, id, options?.permissionMode);
  }

  private notification(method: string, params: Record<string, unknown>) {
    const turn = this.turn;
    if (method !== "session/event" || !turn || params.sessionId !== this.setup.current?.id) return;
    return receiveZCodeTurnEvent(turn, params, () => this.cancelled);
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
    if (!turn || session.id !== this.setup.current?.id || !this.steering.ready())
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
      finishZCodeTurn(turn, this.cancelled);
      if (error instanceof HarnessPromptError) throw error;
      if (error instanceof HarnessTransportError) {
        if (error.nativeCode === -32601) {
          this.setup.disableGuide();
          throw new HarnessPromptError("capabilityUnavailable", false, 409);
        }
        if (error.nativeCode === -32602) throw new HarnessPromptError("invalidInput", false, 409);
        if (!error.dispatched) throw new HarnessPromptError(error.code, false, 409);
      }
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
  }

  private async request(method: string, params: Record<string, unknown>) {
    if (method === "session/requestRuntimePreferences")
      return this.options.application
        ? { nativeSearchEnhancementsEnabled: false, memoryEnabled: false, toolSearchMode: "off" }
        : { nativeSearchEnhancementsEnabled: false };
    if (method !== "interaction/requestPermission") throw new HarnessError("capabilityUnavailable");
    const turn = this.turn;
    if (
      !turn ||
      this.cancelled ||
      this.closing ||
      params.sessionId !== this.setup.current?.id ||
      this.approvals.size >= 16
    )
      return { decision: "deny" };
    if (this.options.application?.nativeOutput && params.toolName === "Write") {
      const once =
        Array.isArray(params.options) &&
        params.options.some((value) => {
          const option = record(value);
          return option.kind === "allow_once" && record(option.response).decision === "allow";
        });
      if (!once) return { decision: "deny" };
      return activeToolPermission(
        () =>
          this.turn === turn &&
          !turn.terminalObserved &&
          !this.closing &&
          !this.cancelled &&
          params.sessionId === this.setup.current?.id,
        () => allowsNativeOutputWrite(this.options.cwd, record(params.input).file_path),
        (allowed) => ({ decision: allowed ? "allow" : "deny" }),
      );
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
      await turn.emit({ type: "permission", id, title: text(params.reason) || text(params.toolName), options });
      return { decision: await response };
    } finally {
      this.approvals.delete(id);
    }
  }

  async prompt(session: HarnessNativeSession, input: HarnessPrompt, emit: ZCodeTurn["emit"]) {
    if (this.turn || session.id !== this.setup.current?.id) throw new HarnessPromptError("busy", false, 409);
    if (input.continuation) this.cancelled = false;
    if (
      input.attachments.length ||
      (input.effort && !this.options.efforts?.includes(input.effort)) ||
      (input.model && input.model !== this.options.model)
    )
      throw new HarnessPromptError("capabilityUnavailable", false, 409);
    if (this.cancelled) return { stopReason: "cancelled" as const };
    const deadline = (this.turnDeadline = new HarnessActivityDeadline(() =>
      this.turn?.reject(new HarnessError("timeout", 504)),
    ));
    const done = new Promise<ZCodeTurnResult>((resolve, reject) => {
      const turn: ZCodeTurn = {
        inputId: input.operationId,
        v4: this.setup.guideSupported,
        emitted: false,
        guides: new Map(),
        emit: (event) => {
          if (event.type !== "text" || event.text.length > 0) deadline.touch();
          return emit(event);
        },
        resolve,
        reject(error) {
          turn.terminalObserved = true;
          reject(error);
        },
      };
      this.turn = turn;
    });
    void done.catch(() => {});
    try {
      if (input.beforeDispatch) await input.beforeDispatch();
      if (this.cancelled) return { stopReason: "cancelled" as const };
      if (this.setup.guideSupported) {
        // V4 runs let the CLI advance its own queue after the foreground turn ends.
        const ack = await this.v4Command(session, input.operationId, "sendText", {
          text: input.text,
          modelSelection: this.setup.selection(input.effort ?? undefined),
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
            modelSelection: this.setup.selection(input.effort ?? undefined),
          }),
        );
        if (result.accepted !== true || result.sessionId !== session.id) throw new HarnessError("invalidProtocol", 503);
      }
      return await done;
    } finally {
      deadline.dispose();
      this.turnDeadline = undefined;
      this.turn = undefined;
      for (const pending of this.approvals.values()) pending.finish("deny");
    }
  }

  async cancel(session: HarnessNativeSession) {
    if (session.id !== this.setup.current?.id) throw new HarnessError("notFound", 404);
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
      finishZCodeTurn(turn, this.cancelled);
    }
  }

  async respondPermission(id: string, optionId: string | null) {
    const pending = this.approvals.get(id);
    if (!pending) throw new HarnessError("notFound", 404);
    const decision = optionId === null ? "deny" : pending.choices.get(optionId);
    if (!decision) throw new HarnessError("invalidInput");
    this.approvals.delete(id);
    pending.finish(decision);
    this.turnDeadline?.touch();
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
