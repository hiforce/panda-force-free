import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { projectSemanticGraph } from "./graph/projection.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import { projectMemories } from "./projection.js";
import { namespace } from "./records.js";
import { projectMemoryAtlas } from "./atlas-projection.js";
import { readMemoryTerrain } from "./terrain.js";

export type MemoryGraphViewOptions = NonNullable<Parameters<typeof readMemoryTerrain>[6]> & { atlas?: boolean };

/** Projects authorized memory evidence into the browsable graph. */
export class ProjectMemoryGraphView {
  constructor(
    private readonly metadata: Pick<RecordStore, "transaction">,
    private readonly evidence: ProjectMemoryEvidence,
  ) {}

  catalog(owner: string, projectId: string, history = false) {
    return this.evidence.catalog(owner, projectId, history);
  }

  read(owner: string, projectId: string, topic?: string, plate?: string, options?: MemoryGraphViewOptions) {
    return this.metadata.transaction(async (tx) => {
      const { groups } = await this.evidence.read(owner, projectId, tx, {
        at: options?.at,
        includeEpisodes: !!(options?.atlas || options?.timeline || options?.focus || options?.place),
      });
      const entries = projectMemories(groups).filter(
        ({ id, episode, state }) =>
          state === "active" &&
          (!episode || options?.atlas || options?.timeline || options?.focus || id === options?.place),
      );
      const curated: MemoryEntry[] = [];
      const episodes: MemoryEntry[] = [];
      for (const entry of entries) {
        if (entry.episode) episodes.push(entry);
        else curated.push(entry);
      }
      const bucket = namespace(owner, projectId);
      const graph = projectSemanticGraph(bucket, [...curated, ...episodes], groups);
      if (options?.atlas) return projectMemoryAtlas(graph.entries, groups, graph.links, options.place);
      return readMemoryTerrain(tx, bucket, graph.entries, groups, topic, plate, options, graph.links);
    });
  }
}
