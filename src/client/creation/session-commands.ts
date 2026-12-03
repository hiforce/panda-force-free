import { isRecord } from "../../shared/records.js";
import {
  creationUpdateGeneration,
  type CreationRequest,
  type CreationSkillSelection,
  type CreationTaskDetail,
} from "../../shared/creation/contracts.js";
import { defaultCreationOutput } from "../../shared/creation/default-output.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { CreationSessionDomain, SessionControlView } from "../contracts/session-workspace.js";
import { documentTreeApi } from "../documents/authoring/tree-api.js";
import { storage } from "../core/storage.js";
import { CreationApiError, creationApiFor } from "./api.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import type { CreationSessionState } from "./session-state.js";
import { creationActive } from "./activity.js";
import { creationCanUpdate } from "./state.js";

export interface CommandPorts {
  t: Translate;
  api(): ReturnType<typeof creationApiFor>;
  controls(): SessionControlView;
  taskForSubmission(): Promise<CreationTaskDetail | undefined>;
  defaultRuntime(): Promise<string> | undefined;
  nativeImageAvailable(runtimeId: string | undefined): Promise<boolean>;
  persist(): void;
  preferenceKey(): string;
  refresh(): Promise<void>;
  renderPending(): void;
  navigate(path: string): void;
  bridge: Pick<CreationWorkspaceBridge, "accepted" | "changed">;
}
type SubmissionIntent = {
  route: NonNullable<CreationSessionState["route"]>;
  epoch: number;
  prompt: string;
  selections: readonly CreationSkillSelection[];
  attachments: { materialId: string }[];
};

/** Pending command identities survive failures and remain scoped to the page model. */
export class CreationSessionCommands {
  private destination?: {
    epoch: number;
    expiresAt: number;
    read: Promise<{ profileId: string; treeVersion: number; outputType: "auto" | "document" }>;
  };
  constructor(
    private readonly state: CreationSessionState,
    private readonly port: CommandPorts,
  ) {}
  private readDestination() {
    const epoch = this.state.epoch;
    if (this.destination?.epoch === epoch && this.destination.expiresAt > Date.now()) return this.destination.read;
    const destination = {
      epoch,
      expiresAt: Infinity,
      read: Promise.all([this.port.api().options(), documentTreeApi.read("personal", AbortSignal.timeout(15000))]).then(
        ([options, tree]) => {
          if (!options.defaultProfileId) throw new Error(this.port.t("creation.unavailable"));
          return {
            profileId: options.defaultProfileId,
            treeVersion: tree.version,
            outputType: defaultCreationOutput(options),
          };
        },
      ),
    };
    this.destination = destination;
    void destination.read.then(
      () => (destination.expiresAt = Date.now() + 15000),
      () => {
        if (this.destination === destination) this.destination = undefined;
      },
    );
    return destination.read;
  }
  warmDestination() {
    void this.readDestination();
  }
  async stop() {
    if (!this.state.route?.id || !this.state.task || !creationActive(this.state.task)) return;
    const id = this.state.task.id || this.state.route.id,
      epoch = this.state.epoch,
      api = this.port.api();
    const active = this.state.stopping.get(id);
    if (active) return active;
    const pending = (async () => {
      await api.cancel(id);
      if (epoch === this.state.epoch) await this.port.refresh();
    })().finally(() => this.state.stopping.delete(id));
    this.state.stopping.set(id, pending);
    return pending;
  }

  async submit(input: Parameters<CreationSessionDomain["submit"]>[0]) {
    const route = this.state.route,
      epoch = this.state.epoch;
    if (!route || this.state.sending.has(route.key)) return;
    const prompt = input.text || this.port.t("creation.attachmentBrief");
    const attachments = input.attachments.map((attachment) => ({ materialId: attachment.materialId! }));
    if (this.state.pending) {
      const request = this.state.pending.request;
      if (
        request.prompt !== prompt ||
        JSON.stringify(request.attachments) !== JSON.stringify(attachments) ||
        JSON.stringify(request.selections ?? []) !== JSON.stringify(input.selections)
      ) {
        this.port.renderPending();
        throw new Error(this.port.t("creation.pendingSubmission"));
      }
    }
    await this.whileSending(route.key, async () => {
      if (!this.state.pending) {
        const pending = await this.prepare({ route, epoch, prompt, attachments, selections: input.selections });
        if (!pending || epoch !== this.state.epoch) return;
        this.state.pending = pending;
        this.port.persist();
      }
      await this.dispatch();
    });
  }

  private async prepare({ route, epoch, prompt, selections, attachments }: SubmissionIntent) {
    const task = route.id ? await this.port.taskForSubmission() : undefined;
    if (epoch !== this.state.epoch) return;
    if (route.id && !task) throw new Error(this.port.t("creation.unavailable"));
    const update = this.state.updateTarget;
    if (
      update &&
      (!creationCanUpdate(task) || task?.id !== update.id || creationUpdateGeneration(task) !== update.generation)
    )
      throw new Error(this.port.t("creation.updateClosed"));

    const controls = this.port.controls();
    const selection = controls.requestedSelection ?? controls;
    const preferredOutput = this.state.output;
    const preferredMedia = this.state.media;
    const [runtimeId, target] = await Promise.all([
      update ? undefined : selection.runtimeId || this.port.defaultRuntime(),
      this.submissionTarget(route, task),
    ]);
    if (epoch !== this.state.epoch) return;
    const output = !update ? (preferredOutput ?? task?.outputType ?? target?.outputType) : undefined;
    const media = !update ? (preferredMedia ?? (preferredOutput ? undefined : task?.media)) : undefined;
    if ((output === "image" || output === "slides") && !media) throw new Error(this.port.t("creation.mediaRequired"));
    if (media?.source === "harness") {
      const nativeImageAvailable = await this.port.nativeImageAvailable(runtimeId);
      if (epoch !== this.state.epoch) return;
      if (!nativeImageAvailable) throw new Error(this.port.t("creation.mediaUnavailable"));
    }
    const id = crypto.randomUUID();
    return {
      id,
      taskId: update?.id || task?.id || route.id || undefined,
      request: {
        id,
        prompt,
        ...(!update || selections.length ? { selections: [...selections] } : {}),
        attachments,
        dialogue: true,
        ...(update
          ? { updateGeneration: update.generation }
          : {
              ...(runtimeId ? { runtimeId } : {}),
              ...(selection.model ? { model: selection.model } : {}),
              ...(selection.effort ? { effort: selection.effort } : {}),
            }),
        ...target,
        ...(output ? { outputType: output } : {}),
        ...(media ? { media } : {}),
      },
    };
  }

  private async submissionTarget(route: SubmissionIntent["route"], task: CreationTaskDetail | undefined) {
    if (route.id)
      return task?.artifact && task.state === "succeeded"
        ? { outputType: defaultCreationOutput(await this.port.api().options()) }
        : undefined;
    const locale = document.documentElement.lang || "en";
    return { ...(await this.readDestination()), projectId: "personal", parentId: null, locale };
  }

  async dispatchPending() {
    const route = this.state.route;
    if (route && this.state.pending) await this.whileSending(route.key, () => this.dispatch());
  }

  private async whileSending(key: string, work: () => Promise<void>) {
    if (this.state.sending.has(key)) return;
    this.state.sending.add(key);
    try {
      this.port.renderPending();
      await work();
    } finally {
      this.state.sending.delete(key);
      if (this.state.route?.key === key) this.port.renderPending();
    }
  }

  private async dispatch() {
    const route = this.state.route,
      pending = this.state.pending,
      epoch = this.state.epoch;
    if (!route || !pending) return;
    const key = this.port.preferenceKey();
    const api = this.port.api();
    const clearPending = () => {
      const saved = storage.getJson(key, null);
      if (isRecord(saved) && isRecord(saved.pending) && saved.pending.id === pending.id)
        storage.setJson(key, { ...saved, pending: null });
      if (this.state.route?.key === route.key && this.state.pending?.id === pending.id) this.state.pending = undefined;
    };
    try {
      const request = { ...pending.request, id: pending.id };
      if ("runtimeId" in request && request.runtimeId === "") Reflect.deleteProperty(request, "runtimeId");
      const result = route.id
        ? await api.message(pending.taskId || this.state.task?.id || route.id, request)
        : await api.submit(request as CreationRequest);
      const sameRound = route.id && (result.task.id === route.id || result.task.id === pending.taskId);
      clearPending();
      const materials = (pending.request.attachments || []) as readonly { materialId: string }[];
      this.port.bridge.accepted(
        route.key,
        sameRound ? route.key : `creation:${route.scope}:${result.task.id}`,
        String(pending.request.prompt),
        materials.map((entry) => entry.materialId),
        pending.request.selections as readonly CreationSkillSelection[] | undefined,
      );
      if (epoch !== this.state.epoch) return;
      if (sameRound) void this.port.refresh();
      else this.port.navigate("/creation/" + encodeURIComponent(result.task.id) + "?creationScope=" + route.scope);
    } catch (error) {
      if (
        error instanceof CreationApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 429].includes(error.status)
      ) {
        clearPending();
        if (this.destination?.epoch === epoch) this.destination = undefined;
        if (epoch === this.state.epoch && error.status === 409) void this.port.refresh();
      }
      throw error;
    }
  }
}
