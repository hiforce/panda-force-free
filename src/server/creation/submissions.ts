import type { CreationMediaBinding, CreationMediaChoice } from "../../shared/creation/media-executors.js";
import { bindingChoice, requestedMedia } from "./media-executors/selection.js";
import type { CreationResult } from "./ports.js";
import type { CreationInputs, CreationInputSnapshot, CreationEngineProfile, CreationRequest } from "./input.js";
import type { SkillCapture } from "../../shared/skills/registry.js";
import type { CreationTask, CreationTaskSpec } from "./contracts.js";
import { CreationError, creationCanContinueFailedTask } from "./contracts.js";
import { creationText, creationRecord, creationUuid } from "./validation.js";
import { creationOperation, creationRequest, creationRequestDigest } from "./requests.js";
import {
  creationFollowUpRequest,
  resolveCreationLineage,
  type CreationLineageAuthority,
  type CreationLineagePlan,
  type CreationLineagePorts,
  type CreationLineageTasks,
} from "./submission-lineage.js";

export interface CreationSubmissionTasks extends CreationLineageTasks {
  create(value: unknown, now: number): CreationResult<CreationTask>;
}
export interface CreationSubmissionAuthority extends CreationLineageAuthority {
  target(owner: string, request: CreationRequest): Promise<void>;
  media?(owner: string, profile: CreationEngineProfile, selection: CreationMediaChoice): Promise<CreationMediaBinding>;
  profile(
    id: string,
    selection?: { runtimeId?: string; model?: string; effort?: string },
    owner?: string,
  ): Promise<CreationEngineProfile>;
  capture(owner: string, request: CreationRequest, requestDigest: string): Promise<SkillCapture>;
}
/** Submission is idempotent before mutable catalogs are consulted. Only the first accepted input snapshot enters the queue. */
export class CreationSubmissions {
  constructor(
    private readonly tasks: CreationSubmissionTasks,
    private readonly inputs: CreationInputs,
    private readonly authority: CreationSubmissionAuthority,
    private readonly now: () => number = Date.now,
    private readonly materials?: import("./materials.js").CreationMaterialPort,
    private readonly messages?: CreationLineagePorts["messages"],
    private readonly savedArtifact?: CreationLineagePorts["savedArtifact"],
    private readonly readProgress?: CreationLineagePorts["readProgress"],
  ) {}
  async recover(owner: string, id: string, operationId: string, expectedProject?: string) {
    const task = await this.tasks.find(owner, creationUuid(id));
    if (!task || (expectedProject !== undefined && task.spec.projectId !== expectedProject))
      throw new CreationError("notFound");
    await this.authority.authorize(owner, task.spec.projectId);
    if (
      task.artifact ||
      (task.failure !== "targetChanged" && task.failure !== "imageCapacity") ||
      !["failed", "committing"].includes(task.state)
    )
      throw new CreationError("conflict");
    const input = await this.inputs.read(task.spec);
    const updates = (await this.messages?.context(owner, id)) || [];
    const skills = updates.length
      ? updates.at(-1)!.payload.skills?.composition.skills || []
      : input.skills.composition.skills;
    return this.write(
      owner,
      {
        id: creationUuid(operationId),
        previousTaskId: task.spec.id,
        projectId: task.spec.projectId,
        treeVersion: task.spec.target.treeVersion,
        parentId: task.spec.target.parentId,
        locale: task.spec.target.locale,
        prompt: input.prompt,
        ...(input.outputType === undefined ? {} : { outputType: input.outputType }),
        ...(input.media ? { media: bindingChoice(input.media) } : {}),
        ...(input.dialogue ? { dialogue: true } : {}),
        profileId: input.profile.id,
        ...(input.profile.runtimeId ? { runtimeId: input.profile.runtimeId } : {}),
        ...(input.profile.model ? { model: input.profile.model } : {}),
        ...(input.profile.effort ? { effort: input.profile.effort } : {}),
        attachments: (input.materials || []).map(({ id }) => ({ materialId: id })),
        selections: skills.map(({ packageId, version, digest, id, parameters }) => ({
          packageId,
          version,
          digest,
          id,
          parameters,
        })),
      },
      { taskId: task.spec.id, inputDigest: task.spec.inputDigest },
      expectedProject,
    );
  }
  async followUp(owner: string, id: string, value: unknown, expectedProject?: string) {
    const request = creationRecord(value, [
        "id",
        "prompt",
        "selections",
        "runtimeId",
        "model",
        "effort",
        "attachments",
        "outputType",
        "media",
        "dialogue",
      ]),
      task = await this.tasks.find(owner, creationUuid(id));
    if (!task || (expectedProject !== undefined && task.spec.projectId !== expectedProject))
      throw new CreationError("notFound");
    await this.authority.authorize(owner, task.spec.projectId);
    const input = await this.inputs.read(task.spec);
    const continuing = creationCanContinueFailedTask(task);
    const updates = continuing ? ((await this.messages?.context(owner, id)) ?? []) : [];
    return this.write(
      owner,
      creationFollowUpRequest(task, input, request, continuing, updates),
      undefined,
      expectedProject,
    );
  }
  async submit(actor: string, value: unknown) {
    return this.write(actor, value);
  }
  private async write(
    actor: string,
    value: unknown,
    recoveryFrom?: import("./input.js").CreationInputSnapshot["recoveryFrom"],
    expectedProject?: string,
  ) {
    const owner = creationText(actor, 200),
      request = creationRequest(value),
      signature = creationRequestDigest(recoveryFrom ? { request, recoveryFrom } : request);
    await this.authority.authorize(owner, request.projectId);
    const prior = await this.tasks.find(owner, request.id);
    if (prior) {
      const saved = await this.inputs.read(prior.spec);
      if (saved.requestDigest !== signature) throw new CreationError("conflict");
      await this.authority.authorize(owner, request.projectId);
      return prior;
    }
    await this.authority.target(owner, request);
    const lineage = await resolveCreationLineage(
      {
        tasks: this.tasks,
        inputs: this.inputs,
        authority: this.authority,
        messages: this.messages,
        savedArtifact: this.savedArtifact,
        readProgress: this.readProgress,
      },
      owner,
      request,
      recoveryFrom,
      expectedProject,
    );
    const captured = await this.capture(owner, request, signature, lineage, recoveryFrom);
    const inputDigest = await this.inputs.put(
      submissionInput(owner, request, signature, lineage, captured, recoveryFrom),
    );
    await this.authority.authorize(owner, request.projectId);
    try {
      return await this.tasks.create(submissionTask(owner, request, lineage, captured, inputDigest), this.now());
    } catch (error) {
      if (!(error instanceof CreationError) || error.code !== "conflict") throw error;
      const accepted = await this.tasks.find(owner, request.id);
      if (!accepted || (await this.inputs.read(accepted.spec)).requestDigest !== signature) throw error;
      await this.authority.authorize(owner, request.projectId);
      return accepted;
    }
  }
  private async capture(
    owner: string,
    request: CreationRequest,
    signature: string,
    lineage: CreationLineagePlan,
    recoveryFrom: CreationInputSnapshot["recoveryFrom"],
  ): Promise<CapturedSubmission> {
    const { recoveredProfile, recoveredMedia, recoveredPolicy } = lineage;
    const permitted = await this.authority.profile(
      request.profileId,
      recoveryFrom ? recoveredProfile : { runtimeId: request.runtimeId, model: request.model, effort: request.effort },
      owner,
    );
    if (recoveredProfile && recoveredProfile.engineId !== permitted.engineId) throw new CreationError("unavailable");
    const profile = structuredClone(recoveredProfile || permitted);
    if (profile.id !== request.profileId) throw new CreationError("unavailable");
    const mediaPolicy = recoveryFrom ? recoveredPolicy : this.authority.media ? true : undefined;
    let media = recoveredMedia;
    if (!recoveryFrom && this.authority.media) {
      const kind = requestedMedia(request.outputType);
      if ((kind === "image" && !request.media) || (request.media && request.media.kind !== kind))
        throw new CreationError("runtimeSelectionUnavailable");
      if (request.media) media = await this.authority.media(owner, profile, request.media);
    }
    const skills = await this.authority.capture(owner, request, signature);
    const outputType =
      request.outputType === "auto" && skills.composition.outputType === "image" ? "image" : request.outputType;
    if (request.attachments?.length && !this.materials) throw new CreationError("unavailable");
    const materials = request.attachments?.length ? await this.materials!.prepare(owner, request.attachments) : [];
    return { profile, skills, outputType, mediaPolicy, media, materials };
  }
}

interface CapturedSubmission {
  profile: CreationEngineProfile;
  skills: SkillCapture;
  outputType: CreationInputSnapshot["outputType"];
  materials: NonNullable<CreationInputSnapshot["materials"]>;
  mediaPolicy: CreationInputSnapshot["mediaPolicy"];
  media: CreationInputSnapshot["media"];
}

function submissionInput(
  owner: string,
  request: CreationRequest,
  signature: string,
  lineage: CreationLineagePlan,
  captured: CapturedSubmission,
  recoveryFrom: CreationInputSnapshot["recoveryFrom"],
): CreationInputSnapshot {
  const { discussion, previous, previousAsset, documentFileLineage } = lineage;
  const { profile, skills, outputType, mediaPolicy, media, materials } = captured;
  return {
    schema: 1,
    taskId: request.id,
    owner,
    projectId: request.projectId,
    requestDigest: signature,
    prompt: request.prompt,
    ...(outputType === undefined ? {} : { outputType }),
    ...(mediaPolicy ? { mediaPolicy } : {}),
    ...(media ? { media } : {}),
    ...(request.dialogue ? { dialogue: true } : {}),
    ...(discussion?.length ? { discussion } : {}),
    profile,
    skills,
    ...(materials.length ? { materials } : {}),
    ...(previous ? { previous } : {}),
    ...(previousAsset ? { previousAsset } : {}),
    ...(documentFileLineage ? { documentFileLineage } : {}),
    ...(recoveryFrom ? { recoveryFrom } : {}),
  };
}

function submissionTask(
  owner: string,
  request: CreationRequest,
  lineage: CreationLineagePlan,
  captured: CapturedSubmission,
  inputDigest: string,
): CreationTaskSpec {
  const { creationKey, document, documentProjectId, documentTreeVersion } = lineage;
  const { skills, outputType } = captured;
  return {
    schema: 1,
    id: request.id,
    owner,
    projectId: request.projectId,
    operationId: creationOperation(owner, request.id),
    kind: outputType ?? "document",
    target: {
      parentId: request.parentId,
      treeVersion: documentTreeVersion ?? request.treeVersion,
      locale: request.locale,
      ...(document ? { document } : {}),
      ...(documentProjectId ? { documentProjectId } : {}),
    },
    inputDigest,
    skillCaptureId: skills.id,
    ...(request.previousTaskId ? { previousTaskId: request.previousTaskId } : {}),
    creationKey,
  };
}
