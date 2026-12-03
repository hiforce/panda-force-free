import type { Translate } from "../../../shared/i18n/messages.js";
import type { PluginPackage } from "../../../shared/plugins/contracts.js";
import type {
  TemplateDefinition,
  TemplateDraft,
  TemplateLibrarySnapshot,
  TemplateRelease,
  TemplateDraftPreview,
} from "../../../shared/plugins/library.js";
import { PluginApiError } from "../api.js";
import { setMessageHtml, errorText } from "../../i18n/index.js";
import { ModalDialog } from "../../ui/modal-dialog.js";

import { templateLibraryApi as api } from "./api.js";
import { TemplateLibraryEditor } from "./editor.js";
import { templateDefinition } from "./defaults.js";
import {
  hideLibrarySampleApproval,
  libraryFrame,
  libraryList,
  showLibraryApproval,
  validationReport,
} from "./views.js";
import { createLibrarySamplePreview } from "./sample-preview.js";
import { createTemplateLibraryCommands, type LibraryOpening, type LibraryTask } from "./commands.js";

/** Server state and working form state have separate owners; list refresh never replaces a dirty editor. */
export function createTemplateLibrary(t: Translate, onClose: () => void, id = "templateLibraryDialog") {
  const modal = new ModalDialog("package-dialog template-library-dialog", { id });
  const { element: dialog } = modal;
  const titleId = id + "Title";
  dialog.setAttribute("aria-labelledby", titleId);
  const get = <T extends HTMLElement>(query: string) => dialog.querySelector<T>(query)!;
  let epoch = 0,
    busy = false,
    dirty = false,
    editor: TemplateLibraryEditor | null = null;
  let current: TemplateDraft | null = null,
    release: TemplateRelease | null = null,
    snapshot: TemplateLibrarySnapshot = { drafts: [], releases: [] };
  let preview: TemplateDraftPreview | null = null,
    discard: (() => void) | null = null;
  let selectedImport: { file: File; epoch: number } | null = null;
  const samplePreview = createLibrarySamplePreview(t, (result) => {
    preview = result;
    controls();
  });
  function controls() {
    const readonly = Boolean(release || (current?.publishedAt !== null && current));
    dialog.setAttribute("aria-busy", String(busy));
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("button"))
      button.disabled = button.dataset.libraryAction === "close" ? false : busy;
    for (const action of ["preview", "validate", "review", "baseline", "review-sample"]) {
      const button = get<HTMLButtonElement>(`[data-library-action="${action}"]`);
      if (button)
        button.disabled = busy || dirty || !current || readonly || (action === "review" && !current.validation?.passed);
    }
    const save = get<HTMLButtonElement>('[data-library-action="save"]');
    if (save) save.disabled = busy || readonly;
    const remove = get<HTMLButtonElement>('[data-library-action="delete"]');
    if (remove) remove.disabled = busy || !current;
    const fork = get<HTMLButtonElement>('[data-library-action="fork"]');
    if (fork) fork.disabled = busy || dirty || (!current && !release);
    editor?.controls(busy, readonly);
    const state = get("#librarySavedState");
    if (state) state.textContent = t(dirty ? "plugins.libraryUnsaved" : "plugins.librarySaved");
  }
  function notice(text: string, failed = false) {
    const node = get("#libraryNotice");
    if (node) {
      node.textContent = text;
      node.dataset.error = String(failed);
    }
  }
  function changed() {
    dirty = true;
    preview = null;
    samplePreview.clear();
    get("#libraryApproval")?.replaceChildren();
    controls();
  }
  function close(notify = true) {
    epoch++;
    samplePreview.clear();
    modal.close();
    dialog.replaceChildren();
    editor = null;
    current = null;
    release = null;
    preview = null;
    discard = null;
    selectedImport = null;
    dirty = false;
    modal.restoreFocus();
    if (notify) onClose();
  }
  function navigate(task: () => void) {
    if (!dirty) return task();
    discard = task;
    get("#libraryDiscard").hidden = false;
    get("#libraryDiscard").scrollIntoView({ block: "nearest" });
  }
  async function run(task: LibraryTask) {
    if (busy || !dialog.open) return;
    busy = true;
    const generation = epoch;
    const active = () => generation === epoch && dialog.open;
    controls();
    notice(t("plugins.working"));
    try {
      await task(active);
    } catch (error) {
      if (active())
        notice(
          errorText(error instanceof PluginApiError ? error.payload : null, t, "plugins.packageUnavailable"),
          true,
        );
    } finally {
      if (active()) {
        busy = false;
        controls();
        importSelected();
      }
    }
  }
  function importSelected() {
    if (busy || !dialog.open || !selectedImport) return;
    const selected = selectedImport;
    selectedImport = null;
    if (selected.epoch !== epoch) return;
    navigate(() => void run((active) => commands.importFile(selected.file, active)));
  }
  function list() {
    setMessageHtml(get("#libraryList"), libraryList(t, snapshot, get<HTMLInputElement>("#librarySearch").value));
  }
  async function refresh(active: LibraryOpening) {
    const next = await api.list();
    if (!active()) return;
    snapshot = next;
    list();
    notice("");
  }
  function install(
    definition: TemplateDefinition,
    draft: TemplateDraft | null = null,
    published: TemplateRelease | null = null,
  ) {
    samplePreview.clear();
    const selected = current?.id === draft?.id ? editor?.selectedFixture : undefined;
    current = draft;
    release = published;
    dirty = !draft && !published;
    preview = null;
    get("#libraryEditorEmpty").hidden = true;
    get("#libraryContent").hidden = false;
    get("#libraryApproval").replaceChildren();
    get("#libraryPreview").replaceChildren();
    get("#libraryDeleteConfirm").hidden = true;
    editor = new TemplateLibraryEditor(get("#libraryEditor"), t, changed, () => {
      samplePreview.clear();
      hideLibrarySampleApproval(get("#libraryApproval"));
    });
    editor.mount(definition, selected);
    setMessageHtml(get("#libraryReport"), validationReport(t, current, release));
    controls();
  }
  function removeSelection() {
    current = null;
    release = null;
    dirty = false;
    editor = null;
    samplePreview.clear();
    get("#libraryContent").hidden = true;
    get("#libraryEditorEmpty").hidden = false;
    get("#libraryEditor").replaceChildren();
    get("#libraryApproval").replaceChildren();
    get("#libraryDeleteConfirm").hidden = true;
  }
  function validateView(draft: TemplateDraft) {
    current = draft;
    get("#libraryApproval").replaceChildren();
    const report = get("#libraryReport");
    setMessageHtml(report, validationReport(t, draft, null));
    dialog.scrollTop = 0;
    get(".template-library-layout").scrollTop = 0;
    get(".template-library-layout > main").scrollTop = 0;
    report.querySelector("h3")?.scrollIntoView({ block: "nearest" });
  }
  const commands = createTemplateLibraryCommands(t, {
    selection: () => ({ draft: current, release, editor, preview }),
    install,
    removeSelection,
    refresh,
    notice,
    validateView,
    showPreview: (draft, fixture) => samplePreview.show(get("#libraryPreview"), draft, fixture),
    nextVersion: () => get<HTMLInputElement>("#libraryNextVersion").value,
    showApproval: (kind, review, approve) => showLibraryApproval(get("#libraryApproval"), t, kind, review, approve),
    clearApproval: () => get("#libraryApproval").replaceChildren(),
    run,
  });
  modal.interceptCancel(() => navigate(() => close()));
  dialog.addEventListener("click", (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-library-action]") : null;
    if (!button || button.disabled) return;
    const name = button.dataset.libraryAction!;
    if (name === "close") return navigate(() => close());
    if (name === "import") return get<HTMLInputElement>("#libraryImport").click();
    if (name === "keep") {
      discard = null;
      get("#libraryDiscard").hidden = true;
      return;
    }
    if (name === "discard") {
      const task = discard;
      discard = null;
      get("#libraryDiscard").hidden = true;
      dirty = false;
      task?.();
      return;
    }
    if (name === "delete" || name === "cancel-delete") {
      get("#libraryDeleteConfirm").hidden = name !== "delete";
      return;
    }
    if (name === "new") return navigate(() => install(templateDefinition()));
    const execute = () => void run((active) => commands.execute(name, button, active));
    if (["select", "release"].includes(name)) navigate(execute);
    else execute();
  });
  return {
    close,
    open(value?: PluginPackage) {
      close(false);
      busy = false;
      setMessageHtml(dialog, libraryFrame(t, titleId));
      if (window.matchMedia("(max-width:700px)").matches) get<HTMLDetailsElement>(".library-browser").open = false;
      modal.show();
      get<HTMLInputElement>("#librarySearch").oninput = list;
      get<HTMLInputElement>("#libraryImport").onchange = () => {
        const input = get<HTMLInputElement>("#libraryImport"),
          file = input.files?.[0];
        if (!file) return;
        selectedImport = { file, epoch };
        input.value = "";
        importSelected();
      };
      void run(async (active) => {
        await refresh(active);
        if (value && active()) install(templateDefinition(value));
      });
    },
  };
}
