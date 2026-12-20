import { dirtyTopics, TopicIndex } from "./topic-index.js";
import { namespace } from "./records.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { associationDocuments } from "./association.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryMaterialSearch } from "./material-search.js";
import { memorySearchDocuments } from "./search-documents.js";
import { ProjectMemorySearch, type MemorySearchProviders } from "./search-index.js";

/** Owns the lifecycle of the rebuildable project-memory indexes. */
export class ProjectMemoryIndexes {
  readonly topics: TopicIndex;
  readonly primary?: ProjectMemorySearch;
  readonly associations?: ProjectMemorySearch;

  constructor(
    metadata: RecordStore,
    evidence: ProjectMemoryEvidence,
    now: () => number,
    searchProviders?: MemorySearchProviders,
    readonly materials?: ProjectMemoryMaterialSearch,
  ) {
    this.topics = new TopicIndex(metadata, evidence);
    if (searchProviders) {
      this.primary = new ProjectMemorySearch(
        metadata,
        searchProviders,
        async (owner, project, salt) => memorySearchDocuments(await evidence.catalog(owner, project), salt),
        now,
      );
      this.associations = new ProjectMemorySearch(
        metadata,
        { local: searchProviders.local },
        async (owner, project, salt) =>
          associationDocuments(
            await metadata.transaction((tx) => evidence.entries(owner, project, tx, undefined, true)),
            salt,
          ),
        now,
        "associations",
      );
    }
  }

  wake() {
    this.primary?.wake();
    this.associations?.wake();
    this.materials?.wake();
  }

  async close() {
    await Promise.all([this.primary?.close(), this.associations?.close(), this.materials?.close()]);
  }

  async dirty(tx: RecordTransaction, owner: string, project: string, createOnly = false, ids?: string[]) {
    await dirtyTopics(tx, namespace(owner, project), ids);
    await this.primary?.dirty(tx, owner, project, createOnly);
    await this.associations?.dirty(tx, owner, project, createOnly);
  }

  async status(owner: string, project: string) {
    const [primary, associations] = await Promise.all([
      this.primary?.status(owner, project),
      this.associations?.status(owner, project),
    ]);
    if (!primary || !associations) return primary;
    const state = primary.state === "ready" ? associations.state : primary.state;
    return { ...primary, state, cleanupPending: primary.cleanupPending || associations.cleanupPending };
  }

  async rebuild(owner: string, project: string) {
    if (!this.primary) throw new HarnessError("unavailable", 503);
    await Promise.all([
      this.primary.ensure(owner, project, true),
      this.associations?.ensure(owner, project, true),
      this.materials?.rebuild(owner, project),
    ]);
    return this.status(owner, project);
  }
}
