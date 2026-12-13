import { bindRemoteProject } from "./remote-project.js";
import { openProjectConnectorPicker } from "./project-connector-picker.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { SearchResults } from "../ui/search-results.js";
import { syncComposerPanelViewport } from "../ui/composer-panel-viewport.js";
import { codexIcon } from "../core/codex-icons.js";
import { setMessageHtml, localizeAttribute, localizeText } from "../i18n/index.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import {
  composerDocumentAttachment,
  readComposerDocumentSpaces,
  readComposerDocumentStorage,
  searchComposerDocuments,
  type ComposerDocument,
} from "./document-sources.js";

interface AddMenuOptions {
  trigger: HTMLButtonElement;
  skills?: HTMLElement;
  executors?: { available(): boolean; open(trigger: HTMLElement): void };
  projectConnectors?: { available(): boolean; session?(): string };
  input: HTMLInputElement;
  t: Translate;
  project?: () => string;
  attach: (name: string, load: () => Promise<File>) => void;
  projects?: {
    load(signal: AbortSignal): Promise<{ id: string; name: string }[]>;
    select(id: string): void;
  };
}

interface AddMenuDialogOptions {
  trigger: HTMLButtonElement;
  heading: HTMLElement;
  showHome(): void;
  cancelRead(): void;
  t: Translate;
}

function bindAddMenuDialog(
  dialog: HTMLDialogElement,
  { trigger, heading, showHome, cancelRead, t }: AddMenuDialogOptions,
) {
  const modal = new ModalDialog(dialog);
  const viewport = () => syncComposerPanelViewport(dialog);
  function close(restore = true) {
    cancelRead();
    modal.close();
    trigger.setAttribute("aria-expanded", "false");
    window.visualViewport?.removeEventListener("resize", viewport);
    window.visualViewport?.removeEventListener("scroll", viewport);
    window.removeEventListener("resize", viewport);
    if (restore) trigger.focus({ preventScroll: true });
  }
  modal.interceptCancel(() => close());
  modal.dismissBackdrop(() => close(), { bubble: true });
  document.body.append(dialog);
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  localizeAttribute(trigger, "title", "composer.addToMessage", undefined, t);
  localizeAttribute(trigger, "aria-label", "composer.addToMessage", undefined, t);
  trigger.onclick = () => {
    if (dialog.open) return;
    if (!dialog.isConnected) document.body.append(dialog);
    showHome();
    viewport();
    const touch = matchMedia("(pointer: coarse), (max-width: 767px)").matches;
    if (touch && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    modal.show({ returnFocus: trigger });
    trigger.setAttribute("aria-expanded", "true");
    heading.focus({ preventScroll: true });
    window.visualViewport?.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("scroll", viewport);
    window.addEventListener("resize", viewport);
  };
  return {
    close,
    dispose() {
      close(false);
      trigger.onclick = null;
      dialog.remove();
    },
  };
}

/** One material entry owns the top layer; asynchronous attachments keep their original draft identity. */
export function createComposerAddMenu({
  trigger,
  skills,
  executors,
  projectConnectors,
  input,
  t,
  project: projectSource,
  attach,
  projects,
}: AddMenuOptions) {
  const project = projectSource ?? (() => "");
  const dialog = document.createElement("dialog");
  dialog.className = "workbench-dialog composer-add-menu composer-panel";
  const titleId = "composer-add-" + crypto.randomUUID();
  dialog.setAttribute("aria-labelledby", titleId);
  setMessageHtml(
    dialog,
    `<header class="composer-panel-heading"><button type="button" class="composer-panel-action" data-add-back hidden data-pf-aria-label="common.back" aria-label="${e(t("common.back"))}">${codexIcon("arrowLeft")}</button><h2 tabindex="-1" id="${titleId}" data-pf-message="composer.addToMessage">${e(t("composer.addToMessage"))}</h2><button type="button" class="composer-panel-action" data-add-close data-pf-aria-label="common.close" aria-label="${e(t("common.close"))}">${codexIcon("x")}</button></header><div data-add-home><div class="composer-add-uploads">${(["camera", "photos", "files"] as const).map((kind) => `<button type="button" data-add-upload="${kind}">${codexIcon(kind === "camera" ? "camera" : kind === "photos" ? "image" : "file")}<span data-pf-message="composer.${kind}">${e(t(`composer.${kind}`))}</span></button>`).join("")}</div><div class="composer-add-sources"><div data-add-skills></div><button type="button" data-add-executors hidden>${codexIcon("plug")}<span><strong data-pf-message="creation.mediaAddExecutor">${e(t("creation.mediaAddExecutor"))}</strong></span>${codexIcon("chevronRight")}</button><button type="button" data-add-connectors hidden>${codexIcon("link")}<span><strong data-pf-message="composer.addConnector">${e(t("composer.addConnector"))}</strong><small data-pf-message="composer.addConnectorHint">${e(t("composer.addConnectorHint"))}</small></span>${codexIcon("chevronRight")}</button><button type="button" data-add-remote hidden>${codexIcon("terminal")}<span><strong data-pf-message="remoteTools.projectTitle">${e(t("remoteTools.projectTitle"))}</strong><small data-pf-message="remoteTools.projectHint">${e(t("remoteTools.projectHint"))}</small></span>${codexIcon("chevronRight")}</button><button type="button" data-add-documents>${codexIcon("folderOpen")}<span><strong data-pf-message="composer.projectDocuments">${e(t("composer.projectDocuments"))}</strong><small data-pf-message="composer.documentSnapshotHint">${e(t("composer.documentSnapshotHint"))}</small></span>${codexIcon("chevronRight")}</button></div></div><section class="composer-add-documents" data-add-document-view hidden><div class="composer-add-document-filters wb-form"><label class="wb-field"><span data-pf-message="composer.documentSpace">${e(t("composer.documentSpace"))}</span><select data-add-space></select></label><label class="wb-field"><span class="sr-only" data-pf-message="composer.searchDocuments">${e(t("composer.searchDocuments"))}</span><input type="search" maxlength="200" data-add-search data-pf-placeholder="composer.searchDocuments" placeholder="${e(t("composer.searchDocuments"))}" autocomplete="off"></label></div><div class="composer-add-document-scroll" tabindex="0"><div data-add-document-list></div><p class="composer-add-status" role="status" data-add-status></p><button type="button" class="wb-button" data-add-more data-pf-message="composer.moreDocuments" hidden>${e(t("composer.moreDocuments"))}</button><button type="button" class="wb-button" data-add-retry data-pf-message="common.retry" hidden>${e(t("common.retry"))}</button></div></section>`,
  );
  if (skills) dialog.querySelector("[data-add-skills]")!.append(skills);
  else dialog.querySelector<HTMLElement>("[data-add-skills]")!.hidden = true;
  if (!projectSource) dialog.querySelector<HTMLElement>("[data-add-documents]")!.hidden = true;
  const executorEntry = dialog.querySelector<HTMLButtonElement>("[data-add-executors]")!;
  const connectorEntry = dialog.querySelector<HTMLButtonElement>("[data-add-connectors]")!;
  const home = dialog.querySelector<HTMLElement>("[data-add-home]")!,
    view = dialog.querySelector<HTMLElement>("[data-add-document-view]")!,
    back = dialog.querySelector<HTMLButtonElement>("[data-add-back]")!,
    heading = dialog.querySelector<HTMLElement>("h2")!,
    search = dialog.querySelector<HTMLInputElement>("[data-add-search]")!,
    space = dialog.querySelector<HTMLSelectElement>("[data-add-space]")!,
    list = dialog.querySelector<HTMLElement>("[data-add-document-list]")!,
    status = dialog.querySelector<HTMLElement>("[data-add-status]")!,
    more = dialog.querySelector<HTMLButtonElement>("[data-add-more]")!,
    retry = dialog.querySelector<HTMLButtonElement>("[data-add-retry]")!;
  const projectSelect = projects ? document.createElement("select") : null;
  if (projectSelect) {
    const field = document.createElement("label"),
      caption = document.createElement("span");
    field.className = "wb-field";
    localizeText(caption, "common.project", undefined, t);
    projectSelect.dataset.addProject = "";
    field.append(caption, projectSelect);
    dialog.querySelector(".composer-add-document-filters")!.prepend(field);
    projectSelect.onchange = () => {
      projects!.select(projectSelect.value);
      sourceReady = false;
      void showDocuments(false);
    };
  }
  const results = new SearchResults({ list, status, more, retry }, () => dialog.open && !view.hidden, t);
  let projectId = "",
    records: ComposerDocument[] = [],
    offset: number | null = null;
  let sourceReady = false,
    fileMode = false,
    head: string | undefined;
  function beginRead() {
    const read = results.start("composer.loadingDocuments", true);
    return {
      signal: AbortSignal.any([read.signal, AbortSignal.timeout(30000)]),
      current: read.current,
    };
  }
  function showHome() {
    results.cancel();
    executorEntry.hidden = !executors?.available();
    connectorEntry.hidden = !projectConnectors?.available();
    remoteVisibility.refresh();
    dialog.querySelector<HTMLElement>(".composer-add-sources")!.hidden =
      !skills && !projectSource && executorEntry.hidden && connectorEntry.hidden;
    home.hidden = false;
    view.hidden = true;
    back.hidden = true;
    localizeText(heading, "composer.addToMessage", undefined, t);
  }
  async function load(reset = true, scroll?: { element: HTMLElement; top: number }) {
    const { current, signal } = beginRead();
    if (reset) {
      records = [];
      list.replaceChildren();
      offset = 0;
      head = undefined;
    }
    try {
      const page = await searchComposerDocuments({
        source: fileMode ? { project: projectId, storage: "files" } : { space: space.value, storage: "legacy" },
        search: search.value,
        offset: offset ?? 0,
        head,
        signal,
      });
      if (!current()) return;
      records.push(...page.documents);
      offset = page.nextOffset;
      if ("head" in page) head = page.head;
      setMessageHtml(
        list,
        records
          .map(
            (record, index) =>
              `<button type="button" class="composer-add-document-row" data-add-document="${index}">${codexIcon("file")}<span><strong data-i18n-ignore>${e(record.title || record.path)}</strong><small data-i18n-ignore>${e(record.path)}</small></span>${codexIcon("plus")}</button>`,
          )
          .join(""),
      );
      results.page(offset !== null, records.length ? null : "composer.noDocuments");
    } catch {
      if (!current()) return;
      results.failed("composer.documentsFailed", () => void load(reset, scroll));
    } finally {
      if (current()) {
        results.settled();
        if (scroll) scroll.element.scrollTop = scroll.top;
      }
    }
  }
  async function showDocuments(refreshProjects = true) {
    home.hidden = true;
    view.hidden = false;
    back.hidden = false;
    localizeText(heading, "composer.projectDocuments", undefined, t);
    if (projects && projectSelect && refreshProjects) {
      const { current, signal } = beginRead();
      list.replaceChildren();
      projectSelect.disabled = true;
      try {
        const entries = await projects.load(signal);
        if (!current()) return;
        setMessageHtml(
          projectSelect,
          entries.map((entry) => `<option value="${e(entry.id)}" data-i18n-ignore>${e(entry.name)}</option>`).join(""),
        );
        if (!entries.some((entry) => entry.id === project())) projects.select(entries[0]?.id ?? "");
        projectSelect.value = project();
        projectSelect.disabled = !entries.length;
      } catch {
        if (current()) {
          sourceReady = false;
          results.failed("composer.documentsFailed", () => void showDocuments(refreshProjects));
          results.settled();
        }
        return;
      }
    }
    if (project() && project() === projectId && sourceReady) {
      const element = dialog.querySelector<HTMLElement>(".composer-add-document-scroll")!;
      await load(true, { element, top: element.scrollTop });
      return;
    }
    projectId = project();
    sourceReady = false;
    results.reset();
    search.value = "";
    space.replaceChildren();
    list.replaceChildren();
    space.disabled = true;
    search.disabled = true;
    if (!projectId) {
      results.status("composer.chooseDocumentProject");
      results.settled();
      return;
    }
    const { current, signal } = beginRead();
    try {
      const storage = await readComposerDocumentStorage(projectId, signal);
      if (!current()) return;
      fileMode = storage === "files";
      space.closest<HTMLElement>("label")!.hidden = fileMode;
      if (fileMode) {
        sourceReady = true;
        search.disabled = false;
        await load();
        return;
      }
      const spaces = await readComposerDocumentSpaces(projectId, signal);
      if (!current()) return;
      setMessageHtml(
        space,
        spaces
          .map(
            (entry) =>
              `<option value="${e(entry.id)}" ${entry.code === "__documents__" ? 'data-pf-message="composer.projectDocuments"' : "data-i18n-ignore"}>${e(entry.code === "__documents__" ? t("composer.projectDocuments") : entry.name)}</option>`,
          )
          .join(""),
      );
      sourceReady = true;
      space.disabled = !spaces.length;
      search.disabled = !spaces.length;
      if (spaces.length) await load();
      else results.status("composer.noDocuments");
    } catch {
      if (!current()) return;
      results.failed("composer.documentsFailed", () => void showDocuments(refreshProjects));
    } finally {
      if (current()) results.settled();
    }
  }
  search.oninput = () => {
    results.schedule(() => void load(), 200, "composer.loadingDocuments");
    list.replaceChildren();
  };
  space.onchange = () => void load();
  more.onclick = () => void load(false);
  const shell = bindAddMenuDialog(dialog, { trigger, heading, showHome, cancelRead: () => results.cancel(), t });
  const { close } = shell;
  const remoteVisibility = bindRemoteProject(dialog, { t, project, projectConnectors, attach, trigger, close });
  connectorEntry.onclick = () => {
    if (!projectConnectors?.available()) return;
    close(false);
    openProjectConnectorPicker({ t, project, attach, trigger });
  };
  executorEntry.onclick = () => {
    if (!executors?.available()) return;
    close(false);
    executors.open(trigger);
  };
  dialog.addEventListener(
    "click",
    (event) => {
      const target = event.target as Element;
      if (target.closest("[data-add-close]")) close();
      else if (target.closest("[data-add-back]")) {
        showHome();
        dialog.querySelector<HTMLButtonElement>("[data-add-documents]")!.focus();
      } else if (target.closest("[data-add-documents]")) void showDocuments();
      else if (target.closest("[data-composer-skill-trigger]")) close(false);
      else {
        const upload = target.closest<HTMLElement>("[data-add-upload]");
        if (upload) {
          close(false);
          input.accept = upload.dataset.addUpload === "files" ? "" : "image/*";
          input.multiple = upload.dataset.addUpload !== "camera";
          if (upload.dataset.addUpload === "camera") input.setAttribute("capture", "environment");
          else input.removeAttribute("capture");
          input.click();
        }
        const selected = target.closest<HTMLElement>("[data-add-document]");
        if (selected) {
          const record = records[Number(selected.dataset.addDocument)];
          if (!record || project() !== projectId) {
            close();
            return;
          }
          // Reserve the original draft with its pinned revision before navigation.
          const attachment = composerDocumentAttachment(projectId, fileMode, record);
          attach(attachment.name, attachment.load);
          close();
        }
      }
    },
    true,
  );
  return {
    ...shell,
    dispose() {
      remoteVisibility.dispose();
      shell.dispose();
    },
  };
}
