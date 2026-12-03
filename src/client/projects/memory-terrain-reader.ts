import type { Translate } from "../../shared/i18n/messages.js";
import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import { runtimeRequest } from "../runtime-access/request.js";
import type { MemoryBrowse } from "./memory-source-link.js";

function terrainQuery(browse: MemoryBrowse) {
  const params = new URLSearchParams();
  if (browse.topic) params.set("topic", browse.topic);
  if (browse.plate) params.set("plate", browse.plate);
  if (browse.place) params.set("place", browse.place);
  if (browse.mode === "terrain") {
    const layout = browse.layout || "atlas";
    params.set("view", layout === "classic" ? "overview" : layout);
    if (layout === "focus") params.set("hops", String(browse.hops ?? 2));
  }
  return params;
}

/** Publishes a terrain snapshot only to the client of the currently active read. */
export class MemoryTerrainReader {
  private readonly request: ReturnType<typeof runtimeRequest>;
  private current: AbortController | undefined;

  constructor(
    t: Translate,
    private readonly path: string,
  ) {
    this.request = runtimeRequest(t);
  }

  async load(browse: MemoryBrowse, presenter: { ready(snapshot: MemoryTerrain): void; failed(error: unknown): void }) {
    this.cancel();
    const request = (this.current = new AbortController());
    const current = () => this.current === request && !request.signal.aborted;
    try {
      const terrain = await this.request<MemoryTerrain>(
        this.path + "memory-terrain?" + terrainQuery(browse),
        "GET",
        undefined,
        request.signal,
      );
      if (!current()) return;
      presenter.ready({
        ...terrain,
        places: terrain.places.filter(({ entry }) => entry.state === "active"),
        links: terrain.links ?? [],
        related: terrain.related ?? [],
      });
    } catch (error) {
      if (current()) presenter.failed(error);
    } finally {
      if (this.current === request) this.current = undefined;
    }
  }

  cancel() {
    this.current?.abort();
    this.current = undefined;
  }
}
