import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import type { MemoryBrowse, MemoryMapLayout } from "./memory-source-link.js";

export type MemoryTerrainViewMode = "terrain" | "evidence";

export class MemoryTerrainSelection {
  view: MemoryTerrainViewMode | undefined;
  place: string;
  layout: MemoryMapLayout;
  hops: 1 | 2;
  private topic: string;
  private plate: string;

  constructor(initial: MemoryBrowse, savedLayout: MemoryMapLayout | undefined) {
    this.topic = initial.topic ?? "";
    this.plate = initial.plate ?? "";
    this.place = initial.place ?? "";
    this.layout = initial.layout ?? savedLayout ?? "atlas";
    this.hops = initial.hops ?? 2;
  }

  browse(): MemoryBrowse {
    return {
      mode: this.view ?? "terrain",
      topic: this.topic || undefined,
      plate: this.plate || undefined,
      place: this.place || undefined,
      layout: this.view === "terrain" ? this.layout : undefined,
      hops: this.hops,
    };
  }

  show(view: MemoryTerrainViewMode, place?: string) {
    this.view = view;
    if (!place) return;
    this.place = place;
    this.topic = this.plate = "";
    if (this.layout !== "classic" && this.layout !== "focus") this.layout = "atlas";
  }

  receive(response: MemoryTerrain) {
    this.topic = response.topic ?? "";
    this.plate = response.plate ?? "";
    if (this.view === "terrain" && this.layout === "focus") this.place = response.place ?? "";
    else if (!response.places.some(({ entry }) => entry.id === this.place))
      this.place = response.place ?? (this.view === "evidence" ? (response.places[0]?.entry.id ?? "") : "");
  }

  changeLayout(next: MemoryMapLayout) {
    if (next === this.layout) return false;
    this.layout = next;
    this.topic = this.plate = "";
    return true;
  }

  changeHops(next: 1 | 2) {
    if (next === this.hops) return false;
    this.hops = next;
    this.plate = "";
    return true;
  }

  changeScope(kind: "topic" | "plate", value: string) {
    if (kind === "topic") {
      this.topic = value;
      this.plate = "";
    } else this.plate = value;
    this.place = "";
  }

  choose(id: string) {
    const pivot = this.view === "terrain" && this.layout === "focus" && id !== this.place;
    this.place = id;
    if (pivot) this.plate = "";
    return pivot;
  }

  movePage(data: MemoryTerrain | undefined, direction: -1 | 1) {
    const index = data?.plates.indexOf(this.plate) ?? -1;
    const next = data?.plates[index + direction];
    if (!next) return false;
    this.plate = next;
    if (this.layout !== "focus") this.place = "";
    return true;
  }

  nextPlace(data: MemoryTerrain | undefined) {
    const places = data?.places ?? [];
    const index = places.findIndex(({ entry }) => entry.id === this.place);
    return places[(index + 1) % places.length]?.entry.id;
  }
}
