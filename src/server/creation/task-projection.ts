import { LEGACY_RUNTIME_ID } from "../../shared/harness/descriptor.js";
import { bindingChoice } from "./media-executors/selection.js";
import {
  creationDocumentArtifact,
  type CreationNotification,
  type CreationTaskView,
} from "../../shared/creation/contracts.js";
import type { CreationInputs } from "./input.js";
import type { CreationArtifact, CreationTask } from "./contracts.js";
import type { CreationNotificationRecord, CreationResult } from "./ports.js";
import type { CreationQuestions } from "./questions/service.js";
import { creationGoalView, type CreationGoalStore } from "./goals/contracts.js";
import type { CreationDocumentPort } from "./integration/document-port.js";

/** Resolve the same authorized task representation for lists, detail and command receipts. */
export class CreationTaskProjection {
  private readonly summaries = new Map<
    string,
    Promise<{
      prompt: string;
      runtimeId?: string;
      media?: import("../../shared/creation/media-executors.js").CreationMediaChoice;
      model: string | null;
      effort: string | null;
      documentTitle?: string;
    }>
  >();
  constructor(
    private readonly tasks: { get(owner: string, id: string): CreationResult<CreationTask> },
    private readonly inputs: Pick<CreationInputs, "read">,
    private readonly questions: Pick<CreationQuestions, "pending">,
    private readonly authorize: (owner: string, projectId: string) => Promise<void>,
    private readonly goals?: Pick<CreationGoalStore, "read">,
    private readonly documentLocation?: CreationDocumentPort["location"],
    private readonly savedArtifact?: (owner: string, id: string) => Promise<CreationArtifact | null>,
  ) {}

  private async summary(owner: string, task: CreationTask) {
    const cacheKey = JSON.stringify([owner, task.spec.inputDigest]);
    let summary = this.summaries.get(cacheKey);
    if (!summary) {
      summary = this.inputs.read(task.spec).then((input) => ({
        prompt: input.prompt,
        runtimeId: input.profile.runtimeId ?? LEGACY_RUNTIME_ID,
        media: input.media ? bindingChoice(input.media) : undefined,
        model: input.profile.model ?? null,
        effort: input.profile.effort ?? null,
        documentTitle: input.previous?.document.title,
      }));
      this.summaries.set(cacheKey, summary);
      const failed = summary;
      void summary.catch(() => {
        if (this.summaries.get(cacheKey) === failed) this.summaries.delete(cacheKey);
      });
      while (this.summaries.size > 128) this.summaries.delete(this.summaries.keys().next().value!);
    }
    return summary;
  }
  async identity(
    owner: string,
    reference: NonNullable<import("./history/contracts.js").CreationHistoryTask["history"]>,
  ) {
    const root = await this.tasks.get(owner, reference.rootId);
    await this.authorize(owner, root.spec.projectId);
    const input = await this.summary(owner, root);
    return { id: root.spec.id, prompt: input.prompt, createdAt: root.createdAt, rounds: reference.rounds };
  }
  async notification(owner: string, record: CreationNotificationRecord): Promise<CreationNotification | undefined> {
    const task = await this.tasks.get(owner, record.taskId);
    const artifact = await this.notificationArtifact(owner, task, "listing");
    if (artifact) return { ...record, title: artifact.title ?? "", kind: artifact.kind, artifact };
  }

  /** Listings omit concealed artifacts. Explicit acknowledgement retains authorization errors. */
  async notificationArtifact(owner: string, task: CreationTask, access: "listing" | "markRead") {
    const artifact = task.artifact;
    if (task.state !== "succeeded" || !artifact) return;
    if (!(await this.notificationProject(owner, task.spec.projectId, access))) return;
    if (
      artifact.projectId !== task.spec.projectId &&
      !(await this.notificationProject(owner, artifact.projectId, access))
    )
      return;
    if (artifact.kind !== "document" || !this.documentLocation) return artifact;

    const location = await this.documentLocation(
      owner,
      task.spec.target.documentProjectId ?? task.spec.projectId,
      artifact.documentId,
    );
    if (!location || !(await this.notificationProject(owner, location.projectId, access))) return;
    return { ...artifact, projectId: location.projectId };
  }

  private async notificationProject(owner: string, projectId: string, access: "listing" | "markRead") {
    try {
      await this.authorize(owner, projectId);
      return true;
    } catch (error) {
      if (access === "markRead") throw error;
      return false;
    }
  }

  async view(owner: string, task: CreationTask): Promise<CreationTaskView> {
    await this.authorize(owner, task.spec.projectId);
    const input = await this.summary(owner, task),
      question = ["running", "queued"].includes(task.state) ? await this.questions.pending(owner, task.spec.id) : null;
    await this.authorize(owner, task.spec.projectId);
    const goalEvent = (await this.goals?.read(owner, task.spec.id)) || null;
    const current = await this.tasks.get(owner, task.spec.id);
    const primary =
      current.artifact ??
      (current.state === "committing" && current.outputDigest && current.failure
        ? await this.savedArtifact?.(owner, current.spec.id)
        : null);
    const documentArtifact = creationDocumentArtifact(primary),
      documentTarget = !primary || primary.kind === "document" ? current.spec.target.document : undefined;
    const documentId = documentArtifact?.documentId ?? documentTarget?.documentId;
    const location =
      documentId && this.documentLocation
        ? await this.documentLocation(
            owner,
            current.spec.target.documentProjectId ?? current.spec.projectId,
            documentId,
          )
        : undefined;
    return {
      ...((task as import("./history/contracts.js").CreationHistoryTask).history
        ? {
            creation: await this.identity(
              owner,
              (task as import("./history/contracts.js").CreationHistoryTask).history!,
            ),
          }
        : {}),
      goal: creationGoalView(goalEvent, current),
      id: current.spec.id,
      projectId: current.spec.projectId,
      state: current.state,
      generation: current.generation,
      prompt: input.prompt,
      outputType: current.spec.kind,
      runtimeId: input.runtimeId,
      ...(input.media ? { media: input.media } : {}),
      model: input.model,
      effort: input.effort,
      artifact: current.artifact,
      ...(documentId && this.documentLocation
        ? { documentStatus: location ? ("available" as const) : ("unavailable" as const) }
        : {}),
      failure: current.failure,
      cancelRequested: current.cancelRequested,
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
      ...(current.spec.previousTaskId ? { previousTaskId: current.spec.previousTaskId } : {}),
      ...(documentId && this.documentLocation
        ? {
            document: {
              documentId,
              ...(location
                ? {
                    projectId: location.projectId,
                    ...(location.projectName ? { projectName: location.projectName } : {}),
                  }
                : {}),
              title: primary?.title || input.documentTitle || input.prompt.slice(0, 100),
              revision: documentArtifact?.revision || documentTarget?.version || 1,
            },
          }
        : documentTarget
          ? {
              document: {
                documentId: documentTarget.documentId,
                title: current.artifact?.title || input.documentTitle || input.prompt.slice(0, 100),
                revision: creationDocumentArtifact(current.artifact)?.revision || documentTarget.version,
              },
            }
          : {}),
      question:
        question &&
        question.generation === current.generation &&
        !current.cancelRequested &&
        ["running", "queued"].includes(current.state)
          ? { id: question.id, questions: question.questions }
          : null,
    };
  }
}
