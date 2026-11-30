import type { CreationMediaBinding, CreationMediaChoice } from "../../shared/creation/media-executors.js";
import { bindingChoice, requestedMedia } from "./media-executors/selection.js";
import type { CreationResult } from "./ports.js";
import type { CreationInputs, CreationEngineProfile, CreationRequest } from "./input.js";
import type { SkillCapture } from "../../shared/skills/registry.js";
import type { CreationTask } from "./contracts.js";
import { CreationError, creationCanContinueFailedTask } from "./contracts.js";
import { creationText, creationRecord, creationUuid } from "./validation.js";
import { creationAttachments, creationOperation, creationRequest, creationRequestDigest } from "./requests.js";

export interface CreationSubmissionTasks {
  find(owner: string, id: string): CreationResult<CreationTask | null>;
  create(value: unknown, now: number): CreationResult<CreationTask>;
}
export interface CreationSubmissionAuthority {
  /** Called again after asynchronous capture and staging; project existence is not a durable permission grant. */
  authorize(owner: string, projectId: string): Promise<void>;
  target(owner: string, request: CreationRequest): Promise<void>;
  media?(owner: string, profile: CreationEngineProfile, selection: CreationMediaChoice): Promise<CreationMediaBinding>;
  revision?: import("./ports.js").CreationDocumentRevisions["read"];
  original?(
    owner: string,
    artifact: import("../../shared/creation/contracts.js").CreationAssetArtifact,
  ): Promise<import("../../shared/creation/contracts.js").CreationAssetArtifact>;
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
    private readonly messages?: Pick<import("./messages/service.js").CreationMessages, "context">,
    private readonly savedArtifact?: (
      owner: string,
      id: string,
    ) => Promise<import("./contracts.js").CreationArtifact | null>,
    private readonly readProgress?: import("./ports.js").CreationProgressStore["list"],
  ) {}
  async recover(owner: string, id: string, operationId: string, expectedProject?: string) {
    const task = await this.tasks.find(owner, creationUuid(id));
    if (!task || (expectedProject !== undefined && task.spec.projectId !== expectedProject))
      throw new CreationError("notFound");
    await this.authority.authorize(owner, task.spec.projectId);
    if (task.artifact || task.failure !== "targetChanged" || !["failed", "committing"].includes(task.state))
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
    const selected = updates.findLast(({ payload }) => !payload.inheritSkills);
    const retainedSkills = selected
      ? (selected.payload.skills?.composition.skills ?? [])
      : input.skills.composition.skills;
    const retainedMaterials = continuing
      ? [...(input.materials ?? []), ...updates.flatMap(({ payload }) => payload.materials)]
      : [];
    const attachments = continuing
      ? [
          ...new Map(
            [
              ...retainedMaterials.map(({ id }) => ({ materialId: id })),
              ...creationAttachments(request.attachments ?? []),
            ].map((material) => [material.materialId, material]),
          ).values(),
        ]
      : request.attachments;
    return this.write(
      owner,
      {
        id: request.id,
        prompt: request.prompt,
        previousTaskId: task.spec.id,
        projectId: task.spec.projectId,
        treeVersion: task.spec.target.treeVersion,
        parentId: task.spec.target.parentId,
        locale: task.spec.target.locale,
        profileId: input.profile.id,
        runtimeId: request.runtimeId ?? input.profile.runtimeId,
        ...(request.dialogue === true || input.dialogue ? { dialogue: true } : {}),
        ...((request.outputType ?? input.outputType) === undefined
          ? {}
          : { outputType: request.outputType ?? input.outputType }),
        ...(request.media !== undefined
          ? { media: request.media }
          : input.media &&
              requestedMedia(String(request.outputType ?? input.outputType)) === input.media.kind &&
              (request.runtimeId === undefined || request.runtimeId === input.profile.runtimeId)
            ? { media: bindingChoice(input.media) }
            : {}),
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.effort === undefined ? {} : { effort: request.effort }),
        ...(attachments === undefined ? {} : { attachments }),
        selections:
          (continuing && Array.isArray(request.selections) && !request.selections.length
            ? undefined
            : request.selections) ??
          retainedSkills.map(({ packageId, version, digest, id, parameters }) => ({
            packageId,
            version,
            digest,
            id,
            parameters,
          })),
      },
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
    let creationKey = "t:" + request.id;
    let previous: import("./input.js").CreationInputSnapshot["previous"];
    let previousAsset: import("./input.js").CreationInputSnapshot["previousAsset"];
    let discussion: import("./input.js").CreationInputSnapshot["discussion"];
    let documentFileLineage: string | undefined;
    let document: import("../../shared/documents/contracts.js").DocumentRevisionReference | undefined;
    let documentProjectId: string | undefined, documentTreeVersion: number | undefined;
    let recoveredProfile: CreationEngineProfile | undefined;
    let recoveredMedia: CreationMediaBinding | undefined, recoveredPolicy: true | undefined;
    if (request.previousTaskId) {
      const task = await this.tasks.find(owner, request.previousTaskId);
      if (!task || task.spec.projectId !== request.projectId) throw new CreationError("notFound");
      await this.authority.authorize(owner, task.spec.projectId);
      const recovery = recoveryFrom?.taskId === task.spec.id && recoveryFrom.inputDigest === task.spec.inputDigest;
      const continuing = !recovery && creationCanContinueFailedTask(task);
      if (
        !recovery &&
        !continuing &&
        task.state !== "replied" &&
        (task.state !== "succeeded" || !task.artifact || !task.outputDigest)
      )
        throw new CreationError("conflict");
      let root = task;
      const seen = new Set([root.spec.id]);
      while (!root.spec.creationKey && root.spec.previousTaskId) {
        const parent = await this.tasks.find(owner, root.spec.previousTaskId);
        if (!parent || parent.spec.projectId !== request.projectId || seen.has(parent.spec.id))
          throw new CreationError("notFound");
        seen.add(parent.spec.id);
        root = parent;
      }
      const rootDocument =
        root.spec.target.document?.documentId || (root.artifact?.kind === "document" ? root.artifact.documentId : null);
      creationKey = root.spec.creationKey ?? (rootDocument ? "d:" + rootDocument : "t:" + root.spec.id);
      const input = await this.inputs.read(task.spec);
      discussion = input.discussion;
      if (task.state === "replied") {
        const answer = (await this.readProgress?.(owner, task.spec.id))?.findLast(
          (event) => event.generation === task.generation && event.stage === "reply",
        )?.text;
        if (!answer) throw new CreationError("unavailable");
        discussion = [...(discussion ?? []), { user: input.prompt.slice(0, 6000), assistant: answer }].slice(-5);
      }
      if (continuing) {
        const updates = (await this.messages?.context(owner, task.spec.id)) ?? [];
        const earlier = [input.prompt, ...updates.map(({ payload }) => payload.prompt)];
        discussion = [
          ...(discussion ?? []),
          ...earlier.slice(-5).map((user) => ({
            user: user.slice(0, 6000),
            assistant: "The previous attempt ended without saving an artifact. Continue with the current user request.",
          })),
        ].slice(-5);
      }
      documentFileLineage = input.documentFileLineage;
      if (recovery) {
        recoveredProfile = input.profile;
        recoveredMedia = input.media;
        recoveredPolicy = input.mediaPolicy;
      }
      let source = task,
        saved = source.artifact ?? (await this.savedArtifact?.(owner, source.spec.id));
      for (let depth = 0; !saved && !source.spec.target.document && depth < 32; depth++) {
        if (!source.spec.previousTaskId) break;
        const parent = await this.tasks.find(owner, source.spec.previousTaskId);
        if (!parent || parent.spec.projectId !== task.spec.projectId) throw new CreationError("notFound");
        source = parent;
        saved = source.artifact ?? (await this.savedArtifact?.(owner, source.spec.id));
      }
      if (saved && saved.kind !== "document") {
        if (request.outputType === undefined || !this.authority.original) throw new CreationError("unavailable");
        previousAsset = {
          taskId: source.spec.id,
          prompt: input.prompt,
          artifact: await this.authority.original(owner, saved),
        };
        documentFileLineage = request.id;
      } else if (saved?.kind === "document" || source.spec.target.document) {
        const documentId =
          (saved?.kind === "document" ? saved.documentId : undefined) || source.spec.target.document?.documentId;
        if (!documentId || !this.authority.revision) throw new CreationError("unavailable");
        const current = await this.authority.revision(
          owner,
          source.spec.target.documentProjectId ?? source.spec.projectId,
          documentId,
        );
        if (expectedProject !== undefined && current.projectId !== expectedProject) throw new CreationError("notFound");
        previous = { prompt: input.prompt, document: current.document };
        document = current.base;
        documentProjectId = current.projectId;
        documentTreeVersion = current.treeVersion;
      } else if (!continuing && source.state !== "replied") throw new CreationError("conflict");
    }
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
    const inputDigest = await this.inputs.put({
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
    });
    await this.authority.authorize(owner, request.projectId);
    try {
      return await this.tasks.create(
        {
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
        },
        this.now(),
      );
    } catch (error) {
      if (!(error instanceof CreationError) || error.code !== "conflict") throw error;
      const accepted = await this.tasks.find(owner, request.id);
      if (!accepted || (await this.inputs.read(accepted.spec)).requestDigest !== signature) throw error;
      await this.authority.authorize(owner, request.projectId);
      return accepted;
    }
  }
}
