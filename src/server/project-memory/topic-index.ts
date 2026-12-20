import type { MemoryEntry, MemoryTopicPage } from "../../shared/project-memory/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import { decode, save } from "./storage/values.js";
import { namespace, entryId, digest } from "./records.js";
import { projectMemories } from "./projection.js";
import { memoryTopicPage } from "./topics.js";

type Delta = { floor: number; changes: [number, string[]][] };
const key = (bucket: string) => "memory-topic-watermark:" + bucket;
export async function dirtyTopics(tx: RecordTransaction, bucket: string, ids?: string[]) {
  const row = await tx.get(key(bucket));
  const prior = decode<Delta>(row);
  const revision = (row?.revision ?? 0) + 1;
  const delta: Delta = ids && ids.length <= 128 && prior ? prior : { floor: revision, changes: [] };
  if (delta.floor !== revision) delta.changes.push([revision, ids!]);
  while (delta.changes.length > 32) delta.floor = delta.changes.shift()![0];
  await save(tx, key(bucket), "memory-topic-watermark", bucket, delta);
}

class Branches {
  readonly entries = new Map<string, MemoryEntry>();
  readonly branches = new Map<string, Map<string, MemoryEntry>>();
  readonly pages = new Map<string, MemoryTopicPage>();
  readonly generations = new Map<string, number | null>();
  revision = 0;
  update(e: MemoryEntry, remove = false) {
    const path = (e.annotations?.path ?? [])
      .map((x) => x.normalize("NFKC").trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 4);
    if (!path.length) path.push("");
    const keys = ["", ...path.map((_, i) => digest(["topic-path", JSON.stringify(path.slice(0, i + 1))]))];
    for (const id of keys) {
      const branch = this.branches.get(id) ?? new Map<string, MemoryEntry>();
      if (remove) branch.delete(e.id);
      else branch.set(e.id, e);
      if (branch.size) this.branches.set(id, branch);
      else this.branches.delete(id);
      this.pages.delete(id);
    }
    if (remove) this.entries.delete(e.id);
    else this.entries.set(e.id, e);
  }
  page(topic: string, q: string, offset: number) {
    const cacheable = !q && !offset;
    const cached = cacheable && this.pages.get(topic);
    if (cached) return cached;
    const result = memoryTopicPage([...(this.branches.get(topic)?.values() ?? [])], topic, q, offset);
    if (cacheable && this.pages.size < 128) this.pages.set(topic, result);
    return result;
  }
}

// The persisted delta cursor is committed together with evidence. Each process
// rebuilds cold branches from authorized evidence and rechecks visibility even on hits.
export class TopicIndex {
  private cache = new Map<string, Branches>();
  constructor(
    private store: RecordStore,
    private evidence: ProjectMemoryEvidence,
  ) {}
  async page(owner: string, project: string, topic: string, q: string, offset: number) {
    const bucket = namespace(owner, project);
    let branch = this.cache.get(bucket);
    // Check out this snapshot exclusively. A failed transaction discards it.
    this.cache.delete(bucket);
    const result = await this.store.transaction(async (tx) => {
      const watermark = await tx.get(key(bucket));
      const delta = decode<Delta>(watermark);
      const revision = watermark?.revision ?? 0;
      if (
        branch &&
        (branch.revision < (delta?.floor ?? 0) ||
          branch.revision > revision ||
          !(await this.evidence.visible(owner, project, branch.generations, tx)))
      )
        branch = undefined;
      if (!branch || revision !== branch.revision) {
        const ids =
          branch && delta
            ? new Set(delta.changes.filter(([r]) => r > branch!.revision).flatMap(([, ids]) => ids))
            : undefined;
        let view = await this.evidence.read(owner, project, tx, {
          select: ids ? (row) => ids.has(entryId(row.key, row.scope)) : undefined,
        });
        if (ids && view.batches.some((b) => !b.undone && b.changes.some((c) => c.ids.some((id) => ids.has(id))))) {
          branch = undefined;
          view = await this.evidence.read(owner, project, tx);
        }
        branch ??= new Branches();
        for (const id of ids ?? []) {
          const old = branch.entries.get(id);
          if (old) branch.update(old, true);
        }
        for (const e of projectMemories(view.groups)) if (e.state === "active") branch.update(e);
        for (const [id, g] of view.generations) branch.generations.set(id, g);
        branch.revision = revision;
        if (view.hasLegacy) branch.revision = -1;
      }
      return branch.page(topic, q, offset);
    });
    if (branch && branch.revision >= 0 && branch.entries.size <= 20000) {
      if (this.cache.size >= 12) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(bucket, branch);
    }
    return result;
  }
}
