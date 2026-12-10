import { HarnessActivityDeadline } from "./turn-idle-timeout.js";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { bridgeErrorCode, NO_ACTIVE_TURN, THREAD_NOT_FOUND } from "../../../shared/bridge-errors.js";
import { isRecord } from "../../../shared/records.js";
import type { EngineDriver, EngineEvent } from "../../../shared/engine/contracts.js";
import type {
  HarnessAgent,
  HarnessAgentEvent,
  HarnessAgentInfo,
  HarnessNativeSession,
  HarnessPrompt,
  HarnessSteering,
} from "../ports.js";
import { CodexProgress } from "./codex-progress.js";
import { rememberApplicationSession } from "../../engines/application-tools/sessions.js";
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");
function nativeInput(input: Pick<HarnessPrompt, "text" | "attachments">) {
  return [
    ...(input.text ? [{ type: "text", text: input.text }] : []),
    ...input.attachments.map((attachment) =>
      attachment.kind === "image"
        ? { type: "localImage", path: attachment.path }
        : { type: "text", text: `Attached file: ${attachment.path}` },
    ),
  ];
}
function codexCatalogMetadata(data: unknown): Pick<HarnessAgentInfo, "protocol" | "catalogPhase"> {
  return {
    catalogPhase: "initialize",
    ...(Array.isArray(data) ? { protocol: "codex-app-server/model-list" as const } : {}),
  };
}

/** Adapts the existing Codex driver without creating or stopping the application's shared daemon. */
export class CodexHarnessAgent implements HarnessAgent {
  private session: HarnessNativeSession | null = null;
  private unsubscribe: (() => void) | null = null;
  private emitter: ((event: HarnessAgentEvent) => Promise<void>) | null = null;
  private completion: {
    resolve(value: { stopReason: "complete" | "cancelled" }): void;
    reject(error: unknown): void;
  } | null = null;
  private notifications: Promise<void> = Promise.resolve();
  private turnId: string | null = null;
  private turnDeadline?: HarnessActivityDeadline;
  private cancelled = false;
  private turnEnded = false;
  private progress = new CodexProgress();
  private terminal: "complete" | "cancelled" | null = null;
  private readonly permissions = new Set<string>();
  private permissionMode: HarnessPermissionMode = "ask";
  constructor(
    private readonly driver: EngineDriver,
    private readonly disposeDriver?: () => void | Promise<void>,
    private readonly persistent = false,
    private readonly fixedConnectorModel?: string,
  ) {
    this.unsubscribe = driver.subscribe((event) => this.event(event));
  }
  async initialize(): Promise<HarnessAgentInfo> {
    const result = record(await this.driver.execute("model.list", {}));
    const info: HarnessAgentInfo = {
      ...codexCatalogMetadata(result.data),
      capabilities: {
        text: true,
        imageInput: true,
        fileInput: true,
        tools: true,
        permissions: true,
        permissionModes: this.fixedConnectorModel ? ["ask"] : ["ask", "full-access"],
        load: this.persistent,
        models: true,
        imageGeneration: "unknown",
      },
      currentModel: null,
      commands: [],
      models: (Array.isArray(result.data) ? result.data : [])
        .map((value) => record(value))
        .filter((value) => typeof value.id === "string" && value.hidden !== true)
        .map((value) => ({
          id: text(value.model) || text(value.id),
          name: text(value.displayName) || text(value.id),
          isDefault: value.isDefault === true,
          defaultEffort: text(value.defaultReasoningEffort) || null,
          efforts: (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : [])
            .map((effort) => record(effort))
            .map((effort) => ({ id: text(effort.reasoningEffort), name: text(effort.reasoningEffort) })),
        })),
    };
    if (this.fixedConnectorModel) {
      const matching = info.models.find((model) => model.id === this.fixedConnectorModel);
      info.models = [
        {
          ...(matching ?? { id: this.fixedConnectorModel, name: this.fixedConnectorModel, efforts: [] }),
          isDefault: true,
        },
      ];
      info.currentModel = this.fixedConnectorModel;
    }
    return info;
  }
  private async open(cwd: string, id?: string, permissionMode: HarnessPermissionMode = "ask") {
    if (this.fixedConnectorModel && permissionMode !== "ask") throw new HarnessError("capabilityUnavailable");
    if (permissionMode !== "ask" && permissionMode !== "full-access") throw new HarnessError("capabilityUnavailable");
    this.permissionMode = permissionMode;
    const result = id
      ? await this.driver.sessions.resume(id).catch((error: unknown) => {
          if (error instanceof Error && /^no rollout found for thread\b/i.test(error.message))
            throw new HarnessError("notFound", 404);
          throw error;
        })
      : record(
          record(
            await this.driver.execute("session.create", {
              cwd,
              ...(this.fixedConnectorModel
                ? { model: this.fixedConnectorModel, modelProvider: "panda_connector" }
                : {}),
              ephemeral: !this.persistent,
              approvalPolicy: permissionMode === "full-access" ? "never" : "on-request",
              sandbox: permissionMode === "full-access" ? "danger-full-access" : "workspace-write",
            }),
          ).thread,
        );
    if (typeof result.id !== "string" || !result.id || (id && result.id !== id))
      throw new HarnessError("invalidProtocol", 503);
    if (result.cwd && result.cwd !== cwd) throw new HarnessError("workspaceUnavailable", 409);
    this.session = { id: result.id, cwd };
    rememberApplicationSession(result.id);
    return this.session;
  }
  create(cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    return this.open(cwd, undefined, options?.permissionMode);
  }
  load(id: string, cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    rememberApplicationSession(id);
    return this.open(cwd, id, options?.permissionMode);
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
    if (!this.emitter || !this.session || params.threadId !== this.session.id) return;
    const emit = this.emitter;
    if (event.kind === "approval") {
      this.progress.flush();
      const id = String(event.envelope.id),
        model = event.envelope.surface?.kind === "approval" ? event.envelope.surface.model : null;
      if (!model) {
        this.driver.respond(event.envelope.id, undefined, { code: -32601, message: "Interaction unavailable" });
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
    } else if (envelope.method === "turn/started") {
      this.turnId = text(record(params.turn).id);
      if (this.cancelled) void this.cancel(this.session).catch(() => {});
      this.notifications = this.notifications.then(() => emit({ type: "activity" }));
    } else if (envelope.method === "turn/completed") {
      this.turnEnded = true;
      this.progress.flush();
      const completion = this.completion,
        turn = record(params.turn);
      this.notifications = this.notifications.then(() => {
        if (turn.status === "completed") {
          this.terminal = "complete";
          completion?.resolve({ stopReason: "complete" });
        } else if (turn.status === "interrupted") {
          this.terminal = "cancelled";
          completion?.resolve({ stopReason: "cancelled" });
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
    if (this.fixedConnectorModel && input.model && input.model !== this.fixedConnectorModel)
      throw new HarnessError("invalidInput");
    if (this.emitter || session.id !== this.session?.id) throw new HarnessError("busy", 409);
    if (this.cancelled) return { stopReason: "cancelled" as const };
    this.terminal = null;
    this.turnEnded = false;
    this.progress = new CodexProgress();
    const done = new Promise<{ stopReason: "complete" | "cancelled" }>((resolve, reject) => {
      this.completion = { resolve, reject };
    });
    void done.catch(() => {});
    const deadline = (this.turnDeadline = new HarnessActivityDeadline(() =>
      this.completion?.reject(new HarnessError("timeout", 504)),
    ));
    this.emitter = (event) => {
      if (event.type !== "text" || event.text.length > 0) deadline.touch();
      return emit(event);
    };
    try {
      if (input.beforeDispatch) await input.beforeDispatch();
      if (this.cancelled) return { stopReason: "cancelled" as const };
      const result = record(
        await this.driver.execute("input.start", {
          threadId: session.id,
          input: [
            ...nativeInput(input),
            ...(input.visualEvidence ?? []).map((item) => ({
              type: "image",
              url: `data:${item.mimeType};base64,${item.base64}`,
            })),
          ],
          ...(this.fixedConnectorModel || input.model ? { model: this.fixedConnectorModel || input.model } : {}),
          ...(input.effort ? { effort: input.effort } : {}),
          approvalPolicy: this.permissionMode === "full-access" ? "never" : "on-request",
          approvalsReviewer: "user",
          sandboxPolicy:
            this.permissionMode === "full-access"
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
      if (this.terminal) return { stopReason: this.terminal };
      throw error;
    } finally {
      deadline.dispose();
      this.turnDeadline = undefined;
      this.progress.flush();
      this.completion = null;
      this.emitter = null;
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
    if (session.id !== this.session?.id || !this.canSteer()) throw new HarnessPromptError("busy", false, 409);
    try {
      await this.driver.execute("input.steer", {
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
    if (session.id !== this.session?.id) throw new HarnessError("notFound", 404);
    if (this.turnId) await this.driver.execute("input.interrupt", { threadId: session.id, turnId: this.turnId });
  }
  async respondPermission(id: string, optionId: string | null) {
    if (!this.permissions.has(id) || (optionId && !["primary", "deny", "leading", "scoped"].includes(optionId)))
      throw new HarnessError("invalidInput");
    this.driver.respond(id, { choiceId: optionId ?? "cancel" });
    this.permissions.delete(id);
    this.turnDeadline?.touch();
  }
  async close() {
    for (const id of this.permissions) {
      try {
        this.driver.respond(id, { choiceId: "cancel" });
      } catch {}
    }
    this.permissions.clear();
    if (this.emitter && this.session) {
      try {
        await this.cancel(this.session);
      } catch {}
    }
    this.completion?.reject(new HarnessError("deliveryUncertain", 409));
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.disposeDriver?.();
  }
}
