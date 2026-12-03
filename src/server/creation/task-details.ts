import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import type { SessionSkillSummary } from "../../shared/session-skills.js";
import { CreationError, type CreationDocumentArtifact, type CreationTask, type CreationTaskSpec } from "./contracts.js";
import { creationGoalView, type CreationGoalStore } from "./goals/contracts.js";
import type { CreationInputs } from "./input.js";
import type { CreationMessages } from "./messages/service.js";
import type { CreationProgressStore, CreationResult } from "./ports.js";
import type { CreationQuestions } from "./questions/service.js";
import type { CreationTaskProjection } from "./task-projection.js";
import { creationUuid } from "./validation.js";
import type { CreationWorkspaces } from "./workspaces.js";

/** Read the authorized conversation, workspace and artifact details for one selected task. */
export class CreationTaskDetails {
  constructor(
    private readonly projection: Pick<CreationTaskProjection, "view">,
    private readonly tasks: { get(owner: string, id: string): CreationResult<CreationTask> },
    private readonly inputs: Pick<CreationInputs, "read">,
    private readonly questions: Pick<CreationQuestions, "historyDetails">,
    private readonly authorize: (owner: string, projectId: string) => Promise<void>,
    private readonly progress?: Pick<CreationProgressStore, "list">,
    private readonly messages?: Pick<CreationMessages, "public">,
    private readonly describeSkills?: (selections: readonly CreationSkillSelection[]) => Promise<SessionSkillSummary[]>,
    private readonly goals?: Pick<CreationGoalStore, "read">,
    private readonly workspaces?: Pick<CreationWorkspaces, "lookup">,
    private readonly fileLocation?: (
      task: CreationTaskSpec,
    ) => Promise<NonNullable<CreationDocumentArtifact["file"]> | null>,
  ) {}

  async read(owner: string, id: string, conversation: boolean, expectedProject?: string): Promise<CreationTaskDetail> {
    const record = await this.tasks.get(owner, creationUuid(id));
    if (expectedProject !== undefined && record.spec.projectId !== expectedProject) throw new CreationError("notFound");
    const task = await this.projection.view(owner, record);
    const reads = [
      Promise.resolve().then(() => this.progress?.list(owner, id, conversation) ?? []),
      Promise.resolve().then(() => (conversation ? this.questions.historyDetails(owner, id) : [])),
    ] as const;
    const [progress, clarifications] = await Promise.all(reads).finally(() => Promise.allSettled(reads));
    await this.authorize(owner, task.projectId);
    const input = await this.inputs.read((await this.tasks.get(owner, id)).spec);
    const messages = conversation ? (await this.messages?.public(owner, id)) || [] : [];
    await this.authorize(owner, task.projectId);
    const selections = input.skills.composition.skills
      .filter((skill) => !(skill.packageId === "panda-force.document-creation" && skill.id === "writing"))
      .map(({ packageId, version, digest, id, parameters }) => ({ packageId, version, digest, id, parameters }));
    const summaries = await this.describeSkills?.(selections);
    const goalEvent = (await this.goals?.read(owner, id)) || null;
    const current = await this.tasks.get(owner, id);
    const workspace = await this.workspaces?.lookup(owner, id);
    const file =
      task.artifact?.kind === "document" && this.fileLocation
        ? await this.fileLocation(current.spec).catch(() => null)
        : undefined;
    const presentations = messages.map(async (message) => ({
      ...message,
      skillSummaries: await this.describeSkills?.(message.selections),
    }));
    const presentedMessages = await Promise.all(presentations).finally(() => Promise.allSettled(presentations));
    await this.authorize(owner, task.projectId);
    return {
      ...task,
      ...(task.artifact?.kind === "document" && file !== undefined
        ? { artifact: { ...task.artifact, file: file ?? undefined } }
        : {}),
      ...(workspace ? { workspaceDirectory: workspace.path } : {}),
      goal: creationGoalView(goalEvent, task),
      goalVersion: goalEvent?.at || 0,
      progress,
      clarifications,
      messages: presentedMessages,
      selections,
      skillSummaries: summaries,
      attachments: (input.materials || []).map((material) => ({
        id: material.id,
        materialId: material.id,
        name: material.name,
        kind: material.kind,
        status: "ready",
        url: "/api/creation-materials/original?id=" + material.id,
      })),
      usage: progress.toReversed().find((event) => event.stage === "usage")?.usage,
    };
  }
}
