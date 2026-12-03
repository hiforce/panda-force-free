import { errorCode, errorStatus } from "../../shared/errors.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import { memoryResolutionKey, resolvedConflictKind } from "./conflict-worker.js";
import type { MemoryReader as Reader, ProjectMemoryEvidence } from "./evidence.js";
import { describeMemory } from "./projection.js";
import {
  digest,
  entryId,
  evidenceKey,
  evidenceKind,
  namespace,
  type MemoryEvidence,
  type MemoryOrder,
} from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import { ProjectTeamMemory, type TeamProof } from "./team.js";

export function createProjectTeamMemory(
  metadata: RecordStore,
  evidence: ProjectMemoryEvidence,
  sources: MemorySourceAccess,
) {
  async function teamPreviewOrigin(owner: string, project: string, id: string, reader: Reader) {
    const { groups } = await evidence.read(owner, project, reader, {
      select: ({ key, scope }) => entryId(key, scope) === id,
    });
    const group = groups.get(id);
    if (!group?.length) return null;
    const entry = describeMemory(id, group);
    if (entry.state !== "active" || entry.value === null) return null;
    const merged = group[0]!.projectedFrom !== undefined;
    const merge = merged
      ? digest([entry.value, [...new Set(group.map(({ projectedFrom }) => projectedFrom))].sort()])
      : undefined;
    const candidates = group
      .filter((item) => !!item.conversationId)
      .sort((left, right) => left.id.localeCompare(right.id));
    const proofSources = merged
      ? [...new Map(candidates.map((item) => [item.projectedFrom, item])).values()]
      : candidates;
    const proofs = proofSources
      .slice(0, 8)
      .map((item) => ({ id: item.id, generation: item.generation!, ...(merge ? { merge } : {}) }));
    if (!(await teamCurrentOrigin(owner, project, id, proofs, reader))) return null;
    return { key: entry.key, scope: entry.scope, value: entry.value, proofs };
  }

  async function teamCurrentOrigin(owner: string, project: string, entry: string, proofs: TeamProof[], reader: Reader) {
    const bucket = namespace(owner, project);
    const replacement = decode<{ order: MemoryOrder }>(await reader.get(`memory-replace:${bucket}:${entry}`));
    const resolution = await reader.get(memoryResolutionKey(bucket, entry));
    const projected =
      resolution?.kind === resolvedConflictKind
        ? ((
            await evidence.read(owner, project, reader, {
              select: ({ key, scope }) => entryId(key, scope) === entry,
            })
          ).groups.get(entry) ?? [])
        : undefined;
    const resolvedProofs = projected ? new Set(projected.map(({ id }) => id)) : null;
    const merged = projected?.[0]?.projectedFrom !== undefined;
    const included = new Set<string>();
    const required = merged ? [...new Set(projected!.map(({ projectedFrom }) => projectedFrom!))].sort() : [];
    const merge = merged ? digest([projected![0]!.value, required]) : undefined;
    if (proofs.some((proof) => proof.merge !== merge)) return null;
    for (const proof of proofs) {
      const row = await reader.get(evidenceKey(proof.id));
      if (row?.kind !== evidenceKind || row.owner !== bucket || (resolvedProofs && !resolvedProofs.has(proof.id)))
        continue;
      const item = decode<MemoryEvidence>(row)!;
      if (
        !item.conversationId ||
        item.episode ||
        item.generation !== proof.generation ||
        entryId(item.key, item.scope) !== entry ||
        (replacement && replacement.order.recordedAt > item.recordedAt)
      )
        continue;
      const source =
        (await sources.readSource(owner, project, item.conversationId, reader)) ??
        (await sources.retainedSource(owner, project, item.conversationId, reader));
      if (
        !source ||
        (item.throughBytes !== undefined && item.throughBytes > source.historyBytes) ||
        (await sources.source(source.id, reader)).generation !== proof.generation
      )
        continue;
      try {
        await sources.authorize(source, "contribute");
      } catch (error) {
        if (["forbidden", "notFound"].includes(errorCode(error)) || [403, 404].includes(errorStatus(error)))
          return null;
        throw error;
      }
      if (!merged) return { key: item.key, scope: item.scope, value: item.value };
      included.add(item.value);
    }
    if (!merged || !required.every((value) => included.has(value))) return null;
    const { key, scope, value } = projected![0]!;
    return { key, scope, value };
  }

  return new ProjectTeamMemory(metadata, teamPreviewOrigin, teamCurrentOrigin);
}
