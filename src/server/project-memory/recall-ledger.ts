import { HarnessError } from "../../shared/harness/contracts.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "../harness/ports.js";
import { decode, save } from "../harness/records.js";
import type { MemoryReader, ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryMaterialSearch } from "./material-search.js";
import { compatibleProjectMemory } from "./projection.js";
import { entryId, recallKind, type MemoryConversation, type MemoryRecall, type MemoryReceipt } from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import type { ProjectTeamMemory } from "./team.js";

const recallKey = (id: string) => `memory-recall:${id}`;

function referenceIds(references: readonly MemoryRecall[]) {
  const privateIds = new Set<string>(),
    teamIds = new Set<string>();
  for (const reference of references)
    if (!reference.material) (reference.team ? teamIds : privateIds).add(reference.id);
  return { privateIds, teamIds };
}
/** Persists recall receipts and validates references before a Harness can reuse them. */
export class MemoryRecallLedger {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<HarnessMetadata, "transaction" | "read" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly sources: Pick<MemorySourceAccess, "readSource" | "recallScope" | "recallAllowed" | "authorize">,
    private readonly team: Pick<ProjectTeamMemory, "catalog">,
    private readonly materials?: Pick<ProjectMemoryMaterialSearch, "current">,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async bindingIsCurrent(conversation: MemoryConversation, references: readonly MemoryRecall[], reader = this.reader) {
    if (!references.length) return true;
    const scoped = await this.sources.recallScope(conversation).catch(() => null);
    if (!scoped || !(await this.sources.recallAllowed(scoped, scoped.projectId, reader))) return false;
    const { projectId } = scoped;
    if (references.some((reference) => reference.projectId !== undefined && reference.projectId !== projectId))
      return false;
    try {
      await this.sources.authorize(scoped);
    } catch {
      return false;
    }
    const { privateIds, teamIds } = referenceIds(references);
    const current =
      privateIds.size || teamIds.size
        ? await this.team.catalog(projectId, reader, { privateIds, teamIds }).catch(() => null)
        : { entries: [] };
    if (!current) return false;
    for (const entry of current.entries) if (teamIds.has(entry.id)) privateIds.add(entryId(entry.key, entry.scope));
    const privateEntries = privateIds.size
      ? await this.evidence.entries(
          conversation.owner,
          projectId,
          reader,
          ({ key, scope }) => privateIds.has(entryId(key, scope)),
          true,
        )
      : [];
    const entries = compatibleProjectMemory(privateEntries, current.entries);
    for (const reference of references) {
      if (!reference.material) continue;
      const current = await this.materials?.current(conversation.owner, projectId, reference.id, reader);
      if (current?.version !== reference.version || current.packageId !== reference.material.packageId) return false;
    }
    return references.every(
      (reference) =>
        reference.material ||
        (reference.team
          ? entries.some((entry) => entry.team && entry.id === reference.id && entry.version === reference.version)
          : entries.some(
              (entry) =>
                entry.id === reference.id &&
                entry.version === reference.version &&
                JSON.stringify(entry.event) === JSON.stringify(reference.event) &&
                (reference.packages ?? []).every((id) => entry.packages?.includes(id)) &&
                (reference.manual ?? []).every((id) => entry.manual?.includes(id)) &&
                reference.sources.every((source) =>
                  entry.sources.some(
                    (candidate) =>
                      candidate.conversationId === source.conversationId && candidate.messageId === source.messageId,
                  ),
                ),
            )),
    );
  }

  async recordRecall(tx: HarnessMetadataTransaction, conversation: MemoryConversation, receipt: MemoryReceipt) {
    await save(tx, recallKey(receipt.runId), recallKind, conversation.id, receipt);
  }

  async confirmRecall(tx: HarnessMetadataTransaction, conversation: MemoryConversation, runId: string) {
    const receipt = decode<MemoryReceipt>(await tx.get(recallKey(runId)));
    if (receipt?.status === "possible") await this.recordRecall(tx, conversation, { ...receipt, status: "sent" });
  }

  async recalls(conversation: MemoryConversation) {
    if (!conversation.projectId || conversation.projectId === "personal") return [];
    const projectId = conversation.projectId;
    return this.metadata.transaction(async (tx) => {
      const current = await this.sources.readSource(conversation.owner, projectId, conversation.id, tx);
      if (!current) throw new HarnessError("notFound", 404);
      const rows = (await tx.list(recallKind, conversation.id, { limit: 40 })).map((row) =>
        decode<MemoryReceipt>(row)!,
      );
      const { privateIds, teamIds } = referenceIds(rows.flatMap((receipt) => receipt.references));
      const entries = privateIds.size
        ? await this.evidence.entries(
            conversation.owner,
            projectId,
            tx,
            ({ key, scope }) => privateIds.has(entryId(key, scope)),
            true,
          )
        : [];
      const team = teamIds.size
        ? ((await this.team.catalog(projectId, tx, { teamIds }).catch(() => null))?.entries ?? [])
        : [];
      return Promise.all(
        rows.map(async ({ runId, status, references }) => {
          const authorized = await Promise.all(
            references.map(async (reference): Promise<MemoryRecall | null> => {
              if (reference.material) {
                const current = await this.materials?.current(conversation.owner, projectId, reference.id, tx);
                return current?.version === reference.version ? reference : null;
              }
              if (reference.team)
                return team.some((item) => item.id === reference.id && item.version === reference.version)
                  ? { id: reference.id, version: reference.version, sources: [], team: true }
                  : null;
              const entry = entries.find(
                (candidate) => candidate.id === reference.id && candidate.version === reference.version,
              );
              const sources = reference.sources.filter((source) =>
                entry?.sources.some(
                  (candidate) =>
                    candidate.conversationId === source.conversationId && candidate.messageId === source.messageId,
                ),
              );
              const packages = (reference.packages ?? []).filter((id) => entry?.packages?.includes(id));
              const manual = (reference.manual ?? []).filter((id) => entry?.manual?.includes(id));
              return sources.length || packages.length || manual.length
                ? {
                    id: reference.id,
                    version: reference.version,
                    sources,
                    ...(packages.length ? { packages } : {}),
                    ...(manual.length ? { manual } : {}),
                  }
                : null;
            }),
          );
          return { runId, status, references: authorized.filter((reference) => reference !== null) };
        }),
      );
    });
  }
}
