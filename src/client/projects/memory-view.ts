import { mountMemoryTopics } from "./memory-topics.js";
import { createMemoryRecordHistory } from "./memory-record-history.js";
import { mountProjectTeamMemory } from "./memory-team.js";
import type { MemoryMaterialSearchPage } from "../../shared/project-memory/materials.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { MemoryEntry, MemoryIndexStatus } from "../../shared/project-memory/contracts.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { memoryBrowse, memorySourceHref, rememberMemoryBrowse, type MemoryView } from "./memory-source-link.js";
import { createMemoryPackages, memoryPackageSources } from "./memory-packages.js";
import { createMemoryTerrainView } from "./memory-terrain-view.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { messageHtml } from "../i18n/index.js";
import { createMemoryViewLayout } from "./memory-view-layout.js";
import type { ContentProject } from "../contracts/content-project.js";

export function createProjectMemoryView(t: Translate, projects: () => ContentProject[]) {
  const request = runtimeRequest(t);
  const packages = createMemoryPackages(t);
  const layout = createMemoryViewLayout(t);
  let section: HTMLElement | undefined;
  let topics: ReturnType<typeof mountMemoryTopics> | undefined;
  let terrain: ReturnType<typeof createMemoryTerrainView> | undefined;
  let controller: AbortController | undefined;
  let teamLifecycle: AbortController | undefined;
  let team: ReturnType<typeof mountProjectTeamMemory> | undefined;
  let project = "";
  let entries: MemoryEntry[] = [];
  let materials: MemoryMaterialSearchPage | undefined;
  let search = "";
  let rebuilding = false;
  let offset: number | null = null;
  const path = () => "/api/projects/" + encodeURIComponent(project) + "/";
  const status = () => section?.querySelector<HTMLElement>("[data-memory-status]");
  const sourceList = (entry: MemoryEntry) => renderSources(t, project, entry);
  const recordHistory = createMemoryRecordHistory({
    t,
    path,
    request,
    sourceList,
    onMissing: () => {
      if (section?.querySelector("[data-memory-topics]:not([hidden])")) topics?.show();
      else if (section) void load();
    },
  });

  async function rebuildIndex(button: HTMLButtonElement) {
    if (!section || rebuilding) return;
    const active = section;
    rebuilding = button.disabled = true;
    try {
      const index = await request<MemoryIndexStatus>(path() + "memory-index", "POST", {});
      if (active === section) layout.renderIndex(active, index);
    } catch (error) {
      if (active === section)
        status()!.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
    } finally {
      if (active === section) {
        rebuilding = false;
        button.disabled = false;
      }
    }
  }
  async function load(append = false) {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    const info = status()!;
    const retry = section!.querySelector<HTMLButtonElement>("[data-memory-retry]")!;
    info.textContent = t("common.pageLoading");
    retry.hidden = true;
    if (!append && !section?.querySelector<HTMLElement>("[data-memory-records]")?.hidden) void team?.refresh(search);
    try {
      const params = new URLSearchParams({
        offset: String(append ? (offset ?? 0) : 0),
        ...(search ? { q: search } : {}),
      });
      const page = await request<{
        entries: MemoryEntry[];
        next: number | null;
        index?: MemoryIndexStatus;
        materials?: MemoryMaterialSearchPage;
      }>(path() + "memory?" + params, "GET", undefined, current.signal);
      if (current.signal.aborted) return;
      entries = append ? [...entries, ...page.entries] : page.entries;
      offset = page.next;
      if (!append) {
        materials = page.materials;
        layout.renderMaterials(section, materials);
      }
      layout.renderEntries(section, { entries, materials, search, offset, sourceList, recordHistory });
      layout.renderIndex(section!, page.index);
      info.textContent = "";
    } catch (error) {
      if (current.signal.aborted) return;
      info.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
      retry.hidden = false;
    }
  }
  return {
    show(host: HTMLElement, id = "") {
      if (section?.parentElement === host && project === id) return;
      recordHistory.cancel();
      controller?.abort();
      teamLifecycle?.abort();
      terrain?.hide();
      topics?.hide();
      topics = undefined;
      team = undefined;
      project = id;
      entries = [];
      search = "";
      rebuilding = false;
      offset = null;
      const member =
        (globalThis as typeof globalThis & { __pandaForceIdentity?: { role?: string } }).__pandaForceIdentity?.role ===
        "member";
      section = layout.mount(
        host,
        id,
        projects().find((item) => item.id === id),
        member,
      );
      if (member) {
        teamLifecycle = new AbortController();
        team = mountProjectTeamMemory(
          section.querySelector<HTMLElement>("[data-memory-team]")!,
          section,
          id,
          t,
          request,
          teamLifecycle.signal,
        );
        void team.refresh();
        return;
      }
      const terrainHost = section.querySelector<HTMLElement>("[data-memory-terrain]")!;
      const records = section.querySelector<HTMLElement>("[data-memory-records]")!;
      teamLifecycle = new AbortController();
      team = mountProjectTeamMemory(
        section.querySelector<HTMLElement>("[data-memory-team]")!,
        records,
        id,
        t,
        request,
        teamLifecycle.signal,
      );
      memoryClick(records, teamLifecycle.signal, "[data-memory-team-publish]", (button) => {
        if (button.dataset.memoryTeamPublish) void team?.publish(button.dataset.memoryTeamPublish, button);
      });
      const params = new URLSearchParams(location.search);
      const initial = memoryBrowse(params);
      if (!["memoryView", "topic", "place", "mapLayout", "plate"].some((key) => params.has(key)))
        initial.mode = "topics";
      const topicHost = section.querySelector<HTMLElement>("[data-memory-topics]")!;
      topics = mountMemoryTopics(
        topicHost,
        id,
        path(),
        t,
        request,
        recordHistory,
        sourceList,
        initial.mode === "topics" ? initial.topic : undefined,
      );
      terrain = createMemoryTerrainView(
        t,
        terrainHost,
        path(),
        id,
        initial.mode === "topics" ? { mode: "terrain" } : initial,
        (browse) => rememberMemoryBrowse(id, browse),
      );
      const modes = section.querySelectorAll<HTMLButtonElement>("[data-memory-mode]");
      const chooseMode = (next: MemoryView, place?: string) => {
        for (const control of modes) control.setAttribute("aria-pressed", String(control.dataset.memoryMode === next));
        records.hidden = next !== "records";
        controller?.abort();
        topicHost.hidden = next !== "topics";
        terrainHost.hidden = next === "topics" || next === "records";
        if (next === "topics") {
          terrain?.hide();
          topics?.show();
          return;
        }
        topics?.hide();
        if (next === "records") {
          rememberMemoryBrowse(id, { mode: "records" });
          terrain?.hide();
        } else terrain?.show(next, place);
      };
      for (const mode of modes)
        mode.onclick = () => {
          if (mode.getAttribute("aria-pressed") === "true") return;
          chooseMode(mode.dataset.memoryMode as MemoryView);
          if (mode.dataset.memoryMode === "records") void load();
        };
      chooseMode(initial.mode);
      memoryClick(records, teamLifecycle.signal, "[data-memory-map-entry]", (button) => {
        if (button.dataset.memoryMapEntry) chooseMode("terrain", button.dataset.memoryMapEntry);
      });
      const importPackage = section.querySelector<HTMLButtonElement>("[data-memory-packages-import]")!;
      const exportPackage = section.querySelector<HTMLButtonElement>("[data-memory-packages-export]")!;
      memoryClick(section, teamLifecycle.signal, "[data-package-source]", (source) =>
        packages.showReferences(project, source),
      );
      section.querySelector<HTMLElement>("[data-memory-materials]")!.onclick = (event) => {
        if (!(event.target instanceof Element)) return;
        const trigger = event.target.closest<HTMLButtonElement>(
          "[data-material-search-result],[data-material-search-refresh]",
        );
        if (!trigger) return;
        if (trigger.hasAttribute("data-material-search-refresh")) {
          void load();
          return;
        }
        const hit = materials?.hits[Number(trigger.dataset.materialSearchResult)];
        if (hit) packages.showMaterial(project, hit, trigger);
      };
      importPackage.onclick = () => packages.showImport(project, importPackage, () => void load());
      exportPackage.onclick = () => packages.showExport(project, exportPackage);
      const searchForm = section.querySelector<HTMLFormElement>("[data-memory-search]")!;
      const query = searchForm.querySelector<HTMLInputElement>("input")!;
      const updateSearch = (value: string) => {
        search = value;
        if (!search) {
          materials = undefined;
          layout.renderMaterials(section, materials);
        }
        void load();
      };
      searchForm.onsubmit = (event) => {
        event.preventDefault();
        updateSearch(query.value.trim());
      };
      const clearQuery = () => {
        if (!query.value && search) updateSearch("");
      };
      query.oninput = clearQuery;
      query.addEventListener("search", clearQuery, { signal: teamLifecycle.signal });
      const rebuild = section.querySelector<HTMLButtonElement>("[data-memory-index-rebuild]")!;
      rebuild.onclick = () => void rebuildIndex(rebuild);
      section.querySelector<HTMLButtonElement>("[data-memory-index-refresh]")!.onclick = () => void load();
      section.querySelector<HTMLButtonElement>("[data-memory-retry]")!.onclick = () => void load();
      section.querySelector<HTMLButtonElement>("[data-memory-more]")!.onclick = () => void load(true);
      if (initial.mode === "records") void load();
    },
    hide() {
      packages.close();
      teamLifecycle?.abort();
      team = undefined;
      terrain?.hide();
      terrain = undefined;
      topics?.hide();
      topics = undefined;
      controller?.abort();
      recordHistory.cancel();
      materials = undefined;
      section = undefined;
    },
  };
}

function renderSources(t: Translate, project: string, entry: MemoryEntry) {
  return `<ul>${entry.sources
    .map(
      (source) =>
        `<li><a href="${escape(memorySourceHref(project, source, memoryBrowse(new URLSearchParams(location.search))))}">${messageHtml("projects.memorySourcePosition", {}, t)}</a></li>`,
    )
    .join(
      "",
    )}${memoryPackageSources(t, entry.packages, entry)}${entry.manual?.length ? `<li>${messageHtml("projects.memoryManualSource", {}, t)}</li>` : ""}</ul>`;
}

function memoryClick(
  host: HTMLElement,
  signal: AbortSignal,
  selector: string,
  action: (button: HTMLButtonElement) => void,
) {
  host.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(selector) : null;
      if (target && host.contains(target)) action(target);
    },
    { signal },
  );
}
