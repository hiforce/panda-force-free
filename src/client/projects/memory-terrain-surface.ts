import type { Translate } from "../../shared/i18n/messages.js";
import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import { setMessageHtml } from "../i18n/index.js";
import { initialAtlasState } from "./memory-atlas-model.js";
import { mountMemoryAtlasView } from "./memory-atlas-view.js";
import type { MemoryBrowse, MemoryMapLayout } from "./memory-source-link.js";
import { mountMemoryTerrainNetwork } from "./memory-terrain-layout.js";
import { createMemoryTerrainMarkup, type MemoryTerrainFilter } from "./memory-terrain-markup.js";

import type { MemoryTerrainViewMode } from "./memory-terrain-selection.js";

type MemoryTerrainFrame = {
  view: MemoryTerrainViewMode;
  layout: MemoryMapLayout;
  filter: MemoryTerrainFilter;
  hops: 1 | 2;
  practicing: boolean;
  browse: MemoryBrowse;
};

const place = "[data-memory-place]";
const placeDetail = "[data-memory-place-detail]";
const marker = ".memory-terrain-marker";

export class MemoryTerrainSurface {
  private atlas: ReturnType<typeof mountMemoryAtlasView> | undefined;
  private network: ReturnType<typeof mountMemoryTerrainNetwork> | undefined;
  private readonly atlasState = initialAtlasState();
  private readonly markup: ReturnType<typeof createMemoryTerrainMarkup>;

  constructor(
    private readonly t: Translate,
    private readonly host: HTMLElement,
    private readonly onAtlasPlace: (id: string, touch?: boolean) => void,
  ) {
    this.markup = createMemoryTerrainMarkup(t);
  }

  get hasAtlas() {
    return Boolean(this.atlas);
  }

  get detail() {
    return this.host.querySelector<HTMLElement>(placeDetail)!;
  }

  renderState(view: MemoryTerrainViewMode | undefined, layout: MemoryMapLayout, content: string) {
    const controls =
      view === "terrain"
        ? `<div class="memory-terrain-controls" data-terrain-view="terrain">${this.markup.controls(layout)}</div>`
        : "";
    setMessageHtml(this.host, controls + content);
  }

  render(data: MemoryTerrain, frame: MemoryTerrainFrame) {
    const { view, layout } = frame;
    if (view === "evidence") {
      setMessageHtml(this.host, this.markup.flow(data, frame.browse));
    } else if (layout === "atlas") {
      setMessageHtml(
        this.host,
        `<div class="memory-atlas-layout"><div data-memory-atlas></div>
        <aside class="memory-place-detail is-empty" aria-live="polite" data-memory-place-detail></aside></div>`,
      );
      this.atlas = mountMemoryAtlasView(
        this.host.querySelector<HTMLElement>("[data-memory-atlas]")!,
        this.t,
        data,
        this.atlasState,
        this.onAtlasPlace,
        this.markup.controls(layout),
      );
    } else {
      this.renderNetwork(data, { layout, filter: frame.filter, hops: frame.hops, practicing: frame.practicing });
    }
  }

  private renderNetwork(
    data: MemoryTerrain,
    {
      layout,
      filter,
      hops,
      practicing,
    }: Pick<MemoryTerrainFrame, "filter" | "hops" | "practicing"> & {
      layout: Exclude<MemoryMapLayout, "atlas">;
    },
  ) {
    setMessageHtml(this.host, this.markup.graph(data, layout, filter, hops, practicing));
    const markers = new Map(
      [...this.host.querySelectorAll<HTMLButtonElement>(marker)].map((control) => [
        control.dataset.memoryPlace!,
        control,
      ]),
    );
    const links = data.links.filter(
      ({ kind }) => filter === "all" || (filter === "dependency" ? kind === "dependsOn" : kind === "sameSource"),
    );
    this.network = mountMemoryTerrainNetwork(
      this.host.querySelector<HTMLCanvasElement>("canvas")!,
      markers,
      data.places,
      links,
      layout,
      hops,
    );
  }

  select(view: MemoryTerrainViewMode | undefined, selected: string, animate: boolean) {
    for (const control of this.host.querySelectorAll<HTMLButtonElement>(place))
      control.setAttribute("aria-pressed", String(control.dataset.memoryPlace === selected));
    if (view === "terrain") {
      this.network?.select(selected, animate);
      this.atlas?.select(selected, animate);
    }
  }

  locate(selected: string) {
    this.atlas?.locate(selected);
  }

  marker(id: string) {
    return this.host.querySelector<HTMLButtonElement>(`[data-memory-place="${CSS.escape(id)}"]`);
  }

  scrollDetailOnMobile() {
    if (matchMedia("(max-width: 760px)").matches) this.detail.scrollIntoView({ block: "nearest" });
  }

  clearNetwork() {
    this.network?.close();
    this.network = undefined;
  }

  clear() {
    this.clearNetwork();
    this.atlas?.close();
    this.atlas = undefined;
  }
}
