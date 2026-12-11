import { createHash } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { stableJson } from "../../../../shared/stable-json.js";
import { FilePackageContent } from "../../../packages/content-store.js";
import { MediaExecutorError, type ExternalMediaBinding, type MediaResult } from "../../media-executors/contracts.js";
import { mediaBinding } from "../../media-executors/selection.js";
import { creationDigest, creationId, creationRecord, creationText, creationUuid } from "../../validation.js";

type Stage = "queued" | "dispatch" | "pending" | "result" | "failed" | "cancelled" | "stoppedLocally";
interface Identity {
  slot: string;
  signature: string;
}
interface Reference extends Identity {
  scopeDigest: string;
}
interface Entry extends Identity {
  stage: Stage;
  scopeDigest?: string;
  taskId?: string;
  bytesDigest?: string;
  invocationId?: string;
}
export interface MediaJobScope {
  owner: string;
  creationId: string;
  projectId: string;
  inputDigest: string;
  binding: ExternalMediaBinding;
}
export type PendingMediaJob = Identity & { scope: MediaJobScope; taskId: string };
export type ReadyMediaJob = Extract<MediaResult, { state: "succeeded" }>;
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const scopeDigest = (scope: MediaJobScope) => digest(stableJson(scope));
const referenceId = (reference: Reference) => digest(stableJson(reference));

function reference(value: unknown): Reference {
  const row = creationRecord(value, ["slot", "signature", "scopeDigest"]);
  return {
    slot: creationDigest(row.slot),
    signature: creationDigest(row.signature),
    scopeDigest: creationDigest(row.scopeDigest),
  };
}

function entry(value: unknown): Entry {
  const row = creationRecord(value, [
    "slot",
    "signature",
    "stage",
    "scopeDigest",
    "taskId",
    "bytesDigest",
    "invocationId",
  ]);
  if (
    row.stage !== "queued" &&
    row.stage !== "dispatch" &&
    row.stage !== "pending" &&
    row.stage !== "result" &&
    row.stage !== "failed" &&
    row.stage !== "cancelled" &&
    row.stage !== "stoppedLocally"
  )
    throw new MediaExecutorError("invalidResult");
  const taskId = row.taskId === undefined ? undefined : creationText(row.taskId, 160),
    bytesDigest = row.bytesDigest === undefined ? undefined : creationDigest(row.bytesDigest),
    invocationId = row.invocationId === undefined ? undefined : creationText(row.invocationId, 160);
  if ((row.stage === "pending") !== !!taskId || (row.stage === "result") !== !!bytesDigest)
    throw new MediaExecutorError("invalidResult");
  return {
    slot: creationDigest(row.slot),
    signature: creationDigest(row.signature),
    stage: row.stage,
    ...(row.scopeDigest !== undefined ? { scopeDigest: creationDigest(row.scopeDigest) } : {}),
    ...(taskId ? { taskId } : {}),
    ...(bytesDigest ? { bytesDigest } : {}),
    ...(invocationId ? { invocationId } : {}),
  };
}

function pendingEntry(value: unknown): PendingMediaJob {
  const row = creationRecord(value, ["slot", "signature", "scope", "taskId"]);
  const scope = creationRecord(row.scope, ["owner", "creationId", "projectId", "inputDigest", "binding"]);
  const binding = mediaBinding(scope.binding);
  if (binding.source !== "executor") throw new MediaExecutorError("invalidResult");
  return {
    slot: creationDigest(row.slot),
    signature: creationDigest(row.signature),
    taskId: creationText(row.taskId, 160),
    scope: {
      owner: creationText(scope.owner, 200),
      creationId: creationUuid(scope.creationId),
      projectId: creationId(scope.projectId),
      inputDigest: creationDigest(scope.inputDigest),
      binding,
    },
  };
}

function absence(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

/** Stores the existing dispatch, provider receipt and result formats together. */
export class MediaJobLedger {
  private readonly jobsRoot: string;
  private readonly jobs: FilePackageContent<Entry>;
  private readonly references: FilePackageContent<Reference>;
  private readonly pending: FilePackageContent<PendingMediaJob>;
  private readonly originals: FilePackageContent<Uint8Array>;
  private readonly pendingRoot: string;

  constructor(root: string) {
    this.jobsRoot = join(root, "jobs");
    this.jobs = new FilePackageContent(this.jobsRoot, {
      maxBytes: 4096,
      encode: async (item) => Buffer.from(stableJson(entry(item))),
      decode: async (bytes) => entry(JSON.parse(Buffer.from(bytes).toString("utf8"))),
      digest: ({ slot, stage }) => digest(stableJson({ slot, stage })),
    });
    this.references = new FilePackageContent(join(root, "references"), {
      maxBytes: 1024,
      encode: async (item) => Buffer.from(stableJson(reference(item))),
      decode: async (bytes) => reference(JSON.parse(Buffer.from(bytes).toString("utf8"))),
      digest: referenceId,
    });
    this.pendingRoot = join(root, "pending");
    this.pending = new FilePackageContent(this.pendingRoot, {
      maxBytes: 4096,
      encode: async (item) => Buffer.from(stableJson(pendingEntry(item))),
      decode: async (bytes) => pendingEntry(JSON.parse(Buffer.from(bytes).toString("utf8"))),
      digest: ({ slot }) => slot,
    });
    this.originals = new FilePackageContent<Uint8Array>(join(root, "results"), {
      maxBytes: 32 * 1024 * 1024,
      extension: ".source",
      encode: async (bytes) => bytes,
      decode: async (bytes) => bytes,
      digest,
    });
  }

  private identity({ owner, binding }: MediaJobScope, callId: string, prompt: string): Identity {
    // Preserve the existing request identity so an earlier receipt cannot be billed again after upgrade.
    return {
      slot: digest(stableJson({ owner, callId })),
      signature: digest(stableJson({ binding, prompt })),
    };
  }

  reference(scope: MediaJobScope, callId: string, prompt: string): Reference {
    return { ...this.identity(scope, callId, prompt), scopeDigest: scopeDigest(scope) };
  }

  async existingId(scope: MediaJobScope, callId: string, prompt: string) {
    const id = referenceId(this.reference(scope, callId, prompt));
    return (await this.references.read(id).catch(absence)) ? id : undefined;
  }

  async receipt(identity: Identity, stage: Stage) {
    const item = await this.jobs.read(digest(stableJson({ slot: identity.slot, stage }))).catch(absence);
    if (item && item.signature !== identity.signature) throw new MediaExecutorError("conflict");
    return item;
  }

  async acknowledged(identity: Identity, scope: MediaJobScope) {
    const saved = await this.pending.read(identity.slot).catch(absence);
    if (saved) {
      if (saved.signature !== identity.signature || stableJson(saved.scope) !== stableJson(scope))
        throw new MediaExecutorError("conflict");
      return saved;
    }
    const legacy = await this.receipt(identity, "pending");
    if (legacy?.taskId) return this.acknowledge(identity, scope, legacy.taskId);
  }

  async acknowledge(identity: Identity, scope: MediaJobScope, taskId: string) {
    const job = pendingEntry({ slot: identity.slot, signature: identity.signature, scope, taskId });
    if (!(await this.pending.insert(job)) && stableJson(await this.pending.read(identity.slot)) !== stableJson(job))
      throw new MediaExecutorError("conflict");
    return job;
  }

  async forget(identity: Identity) {
    await unlink(join(this.pendingRoot, identity.slot + ".json")).catch(absence);
  }

  record(identity: Identity, fields: Omit<Entry, keyof Identity>) {
    return this.jobs.insert({ slot: identity.slot, signature: identity.signature, ...fields });
  }

  /** Only for errors proven to fail before any outbound provider request was sent. */
  async releaseUnsentDispatch(identity: Identity) {
    const id = digest(stableJson({ slot: identity.slot, stage: "dispatch" }));
    await unlink(join(this.jobsRoot, id + ".json")).catch(absence);
  }

  async remember(identity: Reference) {
    const id = referenceId(identity);
    if (!(await this.references.read(id).catch(absence))) await this.references.put(identity);
    return id;
  }

  async loadReference(scope: MediaJobScope, jobId: string) {
    const identity = await this.references.read(creationDigest(jobId)).catch(absence);
    if (!identity || identity.scopeDigest !== scopeDigest(scope)) throw new MediaExecutorError("notFound");
    return identity;
  }

  async pendingIds() {
    const files = (await readdir(this.pendingRoot, { withFileTypes: true }).catch(absence)) ?? [];
    return files.flatMap((file) =>
      file.isFile() && /^[a-f0-9]{64}\.json$/.test(file.name) ? [file.name.slice(0, -5)] : [],
    );
  }

  readPending(id: string) {
    return this.pending.read(id).catch(absence);
  }

  async store(identity: Identity, result: ReadyMediaJob) {
    await this.originals.put(result.bytes);
    await this.record(identity, {
      stage: "result",
      bytesDigest: digest(result.bytes),
      invocationId: result.invocationId,
    });
  }

  async result(identity: Identity) {
    const item = await this.receipt(identity, "result");
    if (!item?.bytesDigest) return undefined;
    const bytes = Buffer.from(await this.originals.read(item.bytesDigest));
    if (digest(bytes) !== item.bytesDigest) throw new MediaExecutorError("invalidResult");
    return { bytes, invocationId: item.invocationId };
  }

  async stopped(identity: Identity) {
    if (await this.receipt(identity, "cancelled")) return "cancelled" as const;
    if (await this.receipt(identity, "stoppedLocally")) return "stoppedLocally" as const;
  }

  async assertRunning(identity: Identity) {
    const stopped = await this.stopped(identity);
    if (stopped) throw new MediaExecutorError(stopped);
    if (await this.receipt(identity, "failed")) throw new MediaExecutorError("failed");
  }
}
