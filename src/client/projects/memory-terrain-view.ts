import { memoryMapLayout, type MemoryBrowse, type MemoryMapLayout } from "./memory-source-link.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { MemoryTerrainDetail } from "./memory-terrain-detail.js";
import type { MemoryTerrainFilter } from "./memory-terrain-markup.js";
import { MemoryTerrainSelection, type MemoryTerrainViewMode } from "./memory-terrain-selection.js";
import { MemoryTerrainSurface } from "./memory-terrain-surface.js";
import { MemoryTerrainReader } from "./memory-terrain-reader.js";

import { STORAGE_KEYS, storage } from "../core/storage.js";

type TerrainControls = {
  selectLayout: (layout: MemoryMapLayout) => void;
  selectFilter: (filter: MemoryTerrainFilter) => void;
  selectScope: (kind: "topic" | "plate", value: string) => void;
  selectHops: (hops: 1 | 2) => void;
  choosePlace: (id: string, restore: boolean, touch: boolean) => void;
  placeAction: (control: HTMLButtonElement) => void;
};

function bindTerrainControls(host: HTMLElement, controls: TerrainControls) {
  host.onchange = ({ target }) => {
    if (!(target instanceof HTMLSelectElement)) return;
    const { value } = target;
    if (target.matches("[data-memory-layout]")) {
      const layout = memoryMapLayout(value);
      if (layout) controls.selectLayout(layout);
      return;
    }
    if (target.matches("[data-memory-filter]")) {
      if (value === "all" || value === "source" || value === "dependency") controls.selectFilter(value);
      return;
    }
    if (target.matches("[data-memory-topic]")) controls.selectScope("topic", value);
    else if (target.matches("[data-memory-plate]")) controls.selectScope("plate", value);
  };
  host.onclick = (event) => {
    const control = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!control || !host.contains(control)) return;
    if (control.dataset.memoryHops) {
      controls.selectHops(control.dataset.memoryHops === "1" ? 1 : 2);
    } else if (control.dataset.memoryRelated || control.dataset.memoryPlace !== undefined) {
      controls.choosePlace(
        control.dataset.memoryRelated ?? control.dataset.memoryPlace!,
        Boolean(control.dataset.memoryRelated),
        Boolean(event.detail),
      );
    } else {
      controls.placeAction(control);
    }
  };
}

export function createMemoryTerrainView(
  t: Translate,
  host: HTMLElement,
  path: string,
  project: string,
  initial: MemoryBrowse,
  onBrowse: (browse: MemoryBrowse) => void,
) {
  const reader = new MemoryTerrainReader(t, path);
  const m = (key: Parameters<typeof messageHtml>[0]) => messageHtml(key, {}, t);
  let retryRestore: string | undefined;
  const detail = new MemoryTerrainDetail(t, path, project);
  let data: MemoryTerrain | undefined;
  const selection = new MemoryTerrainSelection(initial, memoryMapLayout(storage.get(STORAGE_KEYS.memoryMapLayout)));
  let filter: MemoryTerrainFilter = "all";
  const surface = new MemoryTerrainSurface(t, host, (id, touch) => {
    selection.place = id;
    detail.restorePanel();
    detail.concealAnswer();
    showPlace(true);
    if (id && touch) surface.scrollDetailOnMobile();
  });

  const get = <T extends Element>(selector: string) => host.querySelector<T>(selector)!;
  const button = (id: string, caption: string) =>
    `<button type="button" class="wb-button" data-place-action="${id}">${caption}</button>`;
  function showPlace(animate = false) {
    if (!data?.plate) return;
    const location = selection.browse();
    onBrowse(location);
    surface.select(selection.view, selection.place, animate);
    detail.render(surface.detail, data, location);
  }

  function render() {
    const { view, layout, hops } = selection;
    if (!data?.plate || !view) {
      surface.renderState(view, layout, `<p class="memory-terrain-state">${m("projects.memoryEmpty")}</p>`);
      return;
    }
    surface.render(data, { view, layout, filter, hops, practicing: detail.practicing, browse: selection.browse() });
    showPlace();
    if (selection.place) surface.locate(selection.place);
  }

  function clearSnapshot() {
    detail.cancelEvidence();
    surface.clear();
    data = undefined;
  }

  function replacementFocus(previous: Element | null, selector?: string) {
    const doc = host.ownerDocument;
    const active = doc.activeElement;
    if (active?.matches("[data-memory-layout]") && host.contains(active)) return "[data-memory-layout]";
    if (!active || active === previous || active === doc.body || active === doc.documentElement) return selector;
  }

  function load(restore?: string) {
    retryRestore = restore;
    const previousFocus = host.ownerDocument.activeElement;
    clearSnapshot();
    surface.renderState(
      selection.view,
      selection.layout,
      `<p class="memory-terrain-state" role="status">${m("common.pageLoading")}</p>`,
    );
    void reader.load(selection.browse(), {
      ready(response) {
        const focus = replacementFocus(previousFocus, restore);
        data = response;
        selection.receive(response);
        render();
        if (focus)
          (
            host.querySelector<HTMLElement>(focus) ??
            host.querySelector<HTMLElement>(".memory-terrain-marker, .memory-atlas-node")
          )?.focus();
      },
      failed(error) {
        const focus = replacementFocus(previousFocus, restore ? '[data-place-action="retry"]' : undefined);
        surface.renderState(
          selection.view,
          selection.layout,
          `<p role="status" class="memory-terrain-state">${escape(error instanceof Error ? error.message : t("harness.errorUnavailable"))}</p>${button("retry", m("common.retry"))}`,
        );
        if (focus) host.querySelector<HTMLElement>(focus)?.focus();
      },
    });
  }

  function selectLayout(next: MemoryMapLayout) {
    if (!selection.changeLayout(next)) return;
    filter = "all";
    detail.restorePanel();
    if (next === "atlas") detail.stopPractice();
    storage.set(STORAGE_KEYS.memoryMapLayout, next);
    onBrowse(selection.browse());
    void load("[data-memory-layout]");
  }

  function selectFilter(value: MemoryTerrainFilter) {
    filter = value;
    surface.clearNetwork();
    render();
    get<HTMLSelectElement>("[data-memory-filter]").focus();
  }

  function selectScope(kind: "topic" | "plate", value: string) {
    selection.changeScope(kind, value);
    detail.concealAnswer();
    void load(`[data-memory-${kind}]`);
  }

  function selectHops(next: 1 | 2) {
    if (!selection.changeHops(next)) return;
    detail.restorePanel();
    onBrowse(selection.browse());
    void load(`[data-memory-hops="${next}"]`);
  }

  function choosePlace(id: string, restore: boolean, touch = false) {
    if (surface.hasAtlas) {
      surface.locate(id);
      selection.place = id;
      detail.concealAnswer();
      showPlace(true);
      if (restore) surface.marker(id)?.focus({ preventScroll: true });
      return;
    }
    const pivot = selection.choose(id);
    detail.concealAnswer();
    detail.restorePanel();
    const marker = surface.marker(id);
    if (pivot || !marker) {
      void load('.memory-terrain-marker[aria-pressed="true"]');
      return;
    }
    showPlace(true);
    if (restore) marker.focus({ preventScroll: true });
    if (touch && selection.view === "terrain") surface.scrollDetailOnMobile();
  }

  function placeAction(control: HTMLButtonElement) {
    switch (control.dataset.placeAction) {
      case "retry":
        void load(retryRestore ?? "[data-memory-topic], .memory-terrain-marker");
        break;
      case "practice":
        if (detail.togglePractice(control) && !selection.place) selection.place = data?.places[0]?.entry.id ?? "";
        showPlace();
        break;
      case "close-place": {
        const marker = surface.marker(selection.place);
        if (selection.view === "terrain" && selection.layout === "focus") detail.dismissPanel();
        else selection.place = "";
        detail.concealAnswer();
        showPlace();
        marker?.focus();
        break;
      }
      case "page-prev":
      case "page-next": {
        const action = control.dataset.placeAction;
        if (!selection.movePage(data, action === "page-prev" ? -1 : 1)) break;
        detail.concealAnswer();
        void load(`[data-place-action="${action}"]:not(:disabled)`);
        break;
      }
      case "next": {
        const next = selection.nextPlace(data);
        if (next) choosePlace(next, false);
        break;
      }
      case "reveal":
        detail.reveal(host, selection.place, showPlace);
        break;
    }
  }
  bindTerrainControls(host, { selectLayout, selectFilter, selectScope, selectHops, choosePlace, placeAction });
  return {
    show(next: MemoryTerrainViewMode, place?: string) {
      selection.show(next, place);
      if (place) detail.restorePanel();
      if (next === "evidence" || place) detail.stopPractice();
      onBrowse(selection.browse());
      void load(place ? '[data-memory-place][aria-pressed="true"]' : undefined);
    },
    hide() {
      reader.cancel();
      clearSnapshot();
      setMessageHtml(host, "");
    },
  };
}
