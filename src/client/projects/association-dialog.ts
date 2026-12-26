import type { ProductProject } from "../../shared/data-contracts.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { closestElement, findElement, requireElement } from "../core/dom.js";
import { localizeText, messageAttributes, messageHtml, setMessageHtml, setOpaqueText } from "../i18n/index.js";

type AssociationSession = Pick<SessionSummary, "id" | "name" | "cwd">;
interface AssociationDialog {
  dialog: HTMLDialogElement;
  catalog: Pick<
    BusinessProjects,
    | "ready"
    | "load"
    | "sessions"
    | "projects"
    | "get"
    | "assignment"
    | "history"
    | "directoryIndex"
    | "revision"
    | "assign"
  >;
  t: Translate;
  open(title: MessageId, body: string): () => boolean;
  onAssigned?: () => void;
  error(reason: unknown): void;
}

function bindProjectSearch(
  dialog: HTMLDialogElement,
  catalog: Pick<BusinessProjects, "projects" | "get">,
  t: Translate,
  render: () => void,
) {
  const projectSearch = findElement("#associationProjectSearch", dialog);
  if (projectSearch)
    projectSearch.oninput = () => {
      const selector = requireElement("#associationProject", dialog),
        value = selector.value;
      const query = projectSearch.value.trim().toLocaleLowerCase();
      const entries: Pick<ProductProject, "id" | "name" | "code">[] = catalog
        .projects()
        .filter((project) => `${project.name} ${project.code}`.toLocaleLowerCase().includes(query));
      const current = catalog.get(value);
      if (current && !entries.some((project) => project.id === value)) entries.unshift(current);
      const empty = document.createElement("option");
      empty.value = "";
      localizeText(empty, "projects.chooseProjectToLink", undefined, t);
      selector.replaceChildren(empty);
      for (const project of entries) {
        const option = document.createElement("option");
        option.value = project.id;
        setOpaqueText(option, `${project.name} · ${project.code}`);
        selector.append(option);
      }
      selector.value = value;
      render();
    };
}

function loadDirectoryOptions(
  dialog: HTMLDialogElement,
  selector: HTMLSelectElement,
  catalog: Pick<BusinessProjects, "directoryIndex">,
  t: Translate,
  current: () => boolean,
) {
  void catalog.directoryIndex
    .read()
    .then((entries) => {
      if (!current()) return;
      selector.replaceChildren();
      const all = document.createElement("option");
      all.value = "*";
      localizeText(all, "sessions.allDirectories", undefined, t);
      selector.append(all);
      for (const entry of entries) {
        const option = document.createElement("option");
        option.value = JSON.stringify(entry.path);
        setOpaqueText(option, (entry.path || t("common.noWorkingFolder")) + " (" + entry.count + ")");
        selector.append(option);
      }
      selector.disabled = false;
    })
    .catch(() => {
      if (!current()) return;
      const all = document.createElement("option");
      all.value = "*";
      localizeText(all, "sessions.allDirectories", undefined, t);
      selector.replaceChildren(all);
      localizeText(requireElement("#associationDirectoryStatus", dialog), "sessions.directoryLoadFailed", undefined, t);
    });
}

export async function openProjectAssociation(
  { dialog, catalog, t, open, onAssigned, error }: AssociationDialog,
  projectId: string | null,
  sessionIds: readonly string[] | null,
) {
  if (!catalog.ready) await catalog.load();
  const fixedProject = sessionIds === null;
  const selected = new Set(sessionIds || []);
  const known = new Map<string, AssociationSession>(catalog.sessions().map((s) => [s.id, s]));
  let sessions = sessionIds ? sessionIds.map((id) => known.get(id) || { id, name: id }) : [],
    cursor: string | null = null,
    query = "",
    directory: string | undefined,
    requestVersion = 0,
    busy = false,
    saving = false,
    revision = catalog.revision;
  const current = open(
    fixedProject ? "common.linkExistingSessions" : "projects.linkSessionToProject",
    `<form id="projectAssociationForm" class="project-form">
    ${fixedProject ? "" : `<label class="sr-only" for="associationProjectSearch">${messageHtml("sessionview.searchProjects", undefined, t)}</label><input id="associationProjectSearch" type="search" ${messageAttributes("placeholder", "sessionview.searchProjects", undefined, t)} />`}
    <label for="associationProject">${messageHtml("common.project", undefined, t)}</label><select id="associationProject" ${fixedProject ? "disabled" : ""}><option value="" data-pf-message="projects.chooseProjectToLink">${escape(t("projects.chooseProjectToLink"))}</option>${catalog
      .projects()
      .map(
        (p) =>
          `<option value="${escape(p.id)}" ${p.id === projectId ? "selected" : ""}>${escape(p.name)} · ${escape(p.code)}</option>`,
      )
      .join("")}</select>
    <p class="wb-help">${messageHtml("projects.firstLinkIsPermanent", undefined, t)}</p>
    ${fixedProject ? `<label for="associationSearch">${messageHtml("common.searchSessions", undefined, t)}</label><input id="associationSearch" type="search" ${messageAttributes("placeholder", "projects.searchBySessionNameOrWorkingFolder", undefined, t)}><label for="associationDirectory">${messageHtml("sessions.byDirectory", undefined, t)}</label><select id="associationDirectory" class="project-directory-filter" disabled><option value="*">${messageHtml("sessions.loadingDirectories", undefined, t)}</option></select><p id="associationDirectoryStatus" class="wb-help" role="status"></p>` : ""}
    <div id="associationSessions" class="project-session-picker" ${fixedProject ? "" : "hidden"}></div><button type="button" id="associationMore" class="wb-button" hidden>${messageHtml("projects.loadOlderSessions", undefined, t)}</button>
    <footer><span id="associationCount" ${fixedProject ? "" : "hidden"}></span><button type="submit" class="wb-button primary">${messageHtml(fixedProject ? "common.linkSelectedSessions" : "common.saveAssociation", undefined, t)}</button></footer></form>`,
  );
  const form = requireElement("form", dialog),
    list = requireElement("#associationSessions", dialog),
    more = requireElement("#associationMore", dialog),
    submit = requireElement('button[type="submit"]', form);
  bindProjectSearch(dialog, catalog, t, render);
  function render() {
    const available = fixedProject ? sessions.filter((item) => !catalog.assignment(item.id)) : sessions;
    if (fixedProject) for (const id of selected) if (catalog.assignment(id)) selected.delete(id);
    if (fixedProject)
      setMessageHtml(
        list,
        available.length
          ? available
              .map((s) => {
                return `<label class="project-session-option"><input type="checkbox" value="${escape(s.id)}" ${selected.has(s.id) ? "checked" : ""} ${saving ? "disabled" : ""}><span data-i18n-ignore><strong>${escape(s.name || s.id)}</strong><small>${escape(s.cwd || t("common.noWorkingFolder"))}</small></span></label>`;
              })
              .join("")
          : `<p class="wb-help">${messageHtml(busy ? "workbench.loadingSessions" : "common.noMatchingSessions", undefined, t)}</p>`,
      );
    more.hidden = !cursor;
    more.disabled = busy;
    const selectProject = requireElement("#associationProject", dialog);
    submit.disabled = busy || saving || selected.size === 0 || selected.size > 100 || !selectProject.value;
    form.setAttribute("aria-busy", String(saving));
    requireElement("#associationProject", dialog).disabled = fixedProject || saving;
    localizeText(
      submit,
      saving ? "projects.savingAssociation" : fixedProject ? "common.linkSelectedSessions" : "common.saveAssociation",
      undefined,
      t,
    );
    localizeText(
      findElement("#associationCount", dialog),
      "projects.countSessionsSelected",
      { count: selected.size },
      t,
    );
  }
  async function load(append = false) {
    const version = ++requestVersion;
    busy = true;
    render();
    try {
      const result = await catalog.history({ search: query, directory, cursor: append ? (cursor ?? undefined) : "" });
      if (!current() || version !== requestVersion) return;
      const merged = new Map((append ? sessions : []).map((s) => [s.id, s]));
      for (const s of result.sessions) {
        merged.set(s.id, s);
        known.set(s.id, s);
      }
      sessions = [...merged.values()];
      cursor = result.nextCursor;
    } catch (reason) {
      if (current() && version === requestVersion) error(reason);
    } finally {
      if (current() && version === requestVersion) {
        busy = false;
        render();
      }
    }
  }
  list.onchange = (event) => {
    const checkbox = closestElement('input[type="checkbox"]', event.target);
    if (!checkbox) return;
    if (checkbox.checked) selected.add(checkbox.value);
    else selected.delete(checkbox.value);
    render();
  };
  if (fixedProject) {
    const selector = requireElement("#associationDirectory", dialog);
    loadDirectoryOptions(dialog, selector, catalog, t, current);
    selector.onchange = () => {
      const path: unknown = selector.value === "*" ? undefined : JSON.parse(selector.value);
      directory = typeof path === "string" ? path : undefined;
      cursor = null;
      void load();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const search = requireElement("#associationSearch", dialog);
    search.oninput = () => {
      query = search.value;
      clearTimeout(timer);
      requestVersion++;
      timer = setTimeout(() => {
        if (current()) void load();
      }, 250);
    };
    more.onclick = () => void load(true);
    void load();
  } else {
    requireElement("#associationProject", dialog).onchange = render;
    render();
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    const target = fixedProject ? projectId : requireElement("#associationProject", dialog).value;
    if (saving || busy || !target || !selected.size || selected.size > 100) return;
    saving = true;
    render();
    try {
      await catalog.assign(target, [...selected], revision);
      if (current()) dialog.close();
      onAssigned?.();
    } catch (reason) {
      if (current()) {
        error(reason);
        revision = catalog.revision;
      }
    } finally {
      if (current()) {
        saving = false;
        render();
      }
    }
  };
}
