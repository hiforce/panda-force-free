import type { CreationArtifact, CreationAssetArtifact } from "../../shared/creation/contracts.js";
import { bindingChoice, requestedMedia } from "./media-executors/selection.js";
import { creationAttachments } from "./requests.js";
import type { CreationMediaBinding } from "../../shared/creation/media-executors.js";
import type { DocumentRevisionReference } from "../../shared/documents/contracts.js";
import { CreationError, creationCanContinueFailedTask, type CreationTask } from "./contracts.js";
import type { CreationEngineProfile, CreationInputs, CreationInputSnapshot, CreationRequest } from "./input.js";
import type { CreationMessages } from "./messages/service.js";
import type { CreationDocumentRevisions, CreationProgressStore, CreationResult } from "./ports.js";

export interface CreationLineageAuthority {
  authorize(owner: string, projectId: string): Promise<void>;
  revision?: CreationDocumentRevisions["read"];
  original?(owner: string, artifact: CreationAssetArtifact): Promise<CreationAssetArtifact>;
}

export interface CreationLineageTasks {
  find(owner: string, id: string): CreationResult<CreationTask | null>;
}

export interface CreationLineagePorts {
  tasks: CreationLineageTasks;
  inputs: Pick<CreationInputs, "read">;
  authority: CreationLineageAuthority;
  messages?: Pick<CreationMessages, "context">;
  savedArtifact?(owner: string, id: string): Promise<CreationArtifact | null>;
  readProgress?: CreationProgressStore["list"];
}

interface CreationLineageTarget {
  previous?: CreationInputSnapshot["previous"];
  previousAsset?: CreationInputSnapshot["previousAsset"];
  documentFileLineage?: string;
  document?: DocumentRevisionReference;
  documentProjectId?: string;
  documentTreeVersion?: number;
}

export interface CreationLineagePlan extends CreationLineageTarget {
  creationKey: string;
  discussion?: CreationInputSnapshot["discussion"];
  recoveredProfile?: CreationEngineProfile;
  recoveredMedia?: CreationMediaBinding;
  recoveredPolicy?: true;
}

type FindPredecessor = (id: string) => Promise<CreationTask>;
type SavedArtifact = (source: CreationTask) => Promise<CreationArtifact | null>;

async function creationRootKey(task: CreationTask, find: FindPredecessor) {
  let root = task;
  const seen = new Set([root.spec.id]);
  while (!root.spec.creationKey && root.spec.previousTaskId) {
    const parent = await find(root.spec.previousTaskId);
    if (seen.has(parent.spec.id)) throw new CreationError("notFound");
    seen.add(parent.spec.id);
    root = parent;
  }
  const documentId =
    root.spec.target.document?.documentId || (root.artifact?.kind === "document" ? root.artifact.documentId : null);
  return root.spec.creationKey ?? (documentId ? "d:" + documentId : "t:" + root.spec.id);
}

async function continuationDiscussion(
  ports: CreationLineagePorts,
  owner: string,
  task: CreationTask,
  input: CreationInputSnapshot,
  continuing: boolean,
) {
  let discussion = input.discussion;
  if (task.state === "replied") {
    const answer = (await ports.readProgress?.(owner, task.spec.id))?.findLast(
      (event) => event.generation === task.generation && event.stage === "reply",
    )?.text;
    if (!answer) throw new CreationError("unavailable");
    discussion = [...(discussion ?? []), { user: input.prompt.slice(0, 6000), assistant: answer }].slice(-5);
  }
  if (continuing) {
    const updates = (await ports.messages?.context(owner, task.spec.id)) ?? [];
    const earlier = [input.prompt, ...updates.map(({ payload }) => payload.prompt)];
    discussion = [
      ...(discussion ?? []),
      ...earlier.slice(-5).map((user) => ({
        user: user.slice(0, 6000),
        assistant: "The previous attempt ended without saving an artifact. Continue with the current user request.",
      })),
    ].slice(-5);
  }
  return discussion;
}

async function savedPredecessor(task: CreationTask, find: FindPredecessor, savedArtifact: SavedArtifact) {
  let source = task;
  let saved = await savedArtifact(source);
  for (let depth = 0; !saved && !source.spec.target.document && depth < 32; depth++) {
    if (!source.spec.previousTaskId) break;
    source = await find(source.spec.previousTaskId);
    saved = await savedArtifact(source);
  }
  return { source, saved };
}

async function continuationTarget(
  authority: CreationLineageAuthority,
  owner: string,
  request: CreationRequest,
  input: CreationInputSnapshot,
  { source, saved }: Awaited<ReturnType<typeof savedPredecessor>>,
  continuing: boolean,
  expectedProject: string | undefined,
): Promise<CreationLineageTarget> {
  if (saved && saved.kind !== "document") {
    if (request.outputType === undefined || !authority.original) throw new CreationError("unavailable");
    return {
      previousAsset: { taskId: source.spec.id, prompt: input.prompt, artifact: await authority.original(owner, saved) },
      documentFileLineage: request.id,
    };
  }
  const documentFileLineage = input.documentFileLineage;
  if (saved?.kind === "document" || source.spec.target.document) {
    const documentId =
      (saved?.kind === "document" ? saved.documentId : undefined) || source.spec.target.document?.documentId;
    if (!documentId || !authority.revision) throw new CreationError("unavailable");
    const current = await authority.revision(
      owner,
      source.spec.target.documentProjectId ?? source.spec.projectId,
      documentId,
    );
    if (expectedProject !== undefined && current.projectId !== expectedProject) throw new CreationError("notFound");
    return {
      previous: { prompt: input.prompt, document: current.document },
      document: current.base,
      documentProjectId: current.projectId,
      documentTreeVersion: current.treeVersion,
      documentFileLineage,
    };
  }
  if (!continuing && source.state !== "replied") throw new CreationError("conflict");
  return { documentFileLineage };
}

/** Resolve the authorized predecessor independently of admission, artifact capture and durable submission. */
export async function resolveCreationLineage(
  ports: CreationLineagePorts,
  owner: string,
  request: CreationRequest,
  recoveryFrom?: CreationInputSnapshot["recoveryFrom"],
  expectedProject?: string,
): Promise<CreationLineagePlan> {
  if (!request.previousTaskId) return { creationKey: "t:" + request.id };
  const find: FindPredecessor = async (id) => {
    const predecessor = await ports.tasks.find(owner, id);
    if (!predecessor || predecessor.spec.projectId !== request.projectId) throw new CreationError("notFound");
    return predecessor;
  };
  const task = await find(request.previousTaskId);
  await ports.authority.authorize(owner, task.spec.projectId);
  const recovery = recoveryFrom?.taskId === task.spec.id && recoveryFrom.inputDigest === task.spec.inputDigest;
  const continuing = (!recovery || task.failure === "imageCapacity") && creationCanContinueFailedTask(task);
  if (
    !recovery &&
    !continuing &&
    task.state !== "replied" &&
    (task.state !== "succeeded" || !task.artifact || !task.outputDigest)
  )
    throw new CreationError("conflict");
  const creationKey = await creationRootKey(task, find);
  const input = await ports.inputs.read(task.spec);
  const discussion = await continuationDiscussion(ports, owner, task, input, continuing);
  const predecessor = await savedPredecessor(
    task,
    find,
    async (source) => source.artifact ?? (await ports.savedArtifact?.(owner, source.spec.id)) ?? null,
  );
  return {
    creationKey,
    discussion,
    ...(recovery
      ? {
          recoveredProfile: input.profile,
          recoveredMedia: input.media,
          recoveredPolicy: input.mediaPolicy,
        }
      : {}),
    ...(await continuationTarget(ports.authority, owner, request, input, predecessor, continuing, expectedProject)),
  };
}

/** Failed attempts retain owned materials and the last deliberate skill selection. */
export function creationFollowUpRequest(
  task: CreationTask,
  input: CreationInputSnapshot,
  request: Record<string, unknown>,
  continuing: boolean,
  updates: Awaited<ReturnType<CreationMessages["context"]>>,
) {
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
  return {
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
  };
}
