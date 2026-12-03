import { composerFrame, refreshComposerFrame } from "../../composer/creation-composer-frame.js";
import type { GadgetPresentation } from "../../../gadget/sdk/client/capabilities.js";
import { CreationSkills } from "../skills.js";
import { type CreationDrafts, selectCreationSkill, type CreationDraft } from "../../creation-drafts/store.js";
import { DocumentApiError } from "../../documents/api.js";
import { DOCUMENT_CREATION_CAPABILITIES } from "../../../shared/creation/contracts.js";
import type { ManagedTemplate } from "../../../shared/templates/catalog.js";
import { isRecord } from "../../../shared/records.js";
import { errorText, setMessageHtml } from "../../i18n/index.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { createComposerDisclosure } from "../../composer/message-composer-disclosure.js";
import { createComposerDestination, type ComposerProject } from "./destination.js";
import { createComposerDocumentSubmission } from "./document-submission.js";

export interface DocumentComposerAccess {
  identity: string;
  project: string;
  drafts(project: string): CreationDrafts;
  navigate(path: string): void;
  projects(): ComposerProject[];
  startTask(prompt: string, project: string): void;
  taskDraft(project: string): string;
  creationClosed?(): void;
}

/** One input dispatches plain tasks to the native transaction and selected skills to the document adapter. */
export function createDocumentComposer(root: HTMLElement, initial: GadgetPresentation, access: DocumentComposerAccess) {
  let context = initial,
    scope = access.project,
    store = access.drafts(scope),
    skills: CreationSkills | null = null,
    live = true,
    epoch = 0,
    busy = false;
  let disclosure: ReturnType<typeof createComposerDisclosure> | null = null;
  const request = new AbortController();
  const submission = createComposerDocumentSubmission(initial, access.identity, request.signal);
  let failure: unknown = null;
  if (!store.load()) {
    const prompt = access.taskDraft(scope);
    if (prompt) store.save({ prompt, profileId: "", parentId: null, selections: [], pending: null, skillsVersion: 2 });
  }
  const draft = (): CreationDraft =>
    store.load() ?? { prompt: "", profileId: "", parentId: null, selections: [], pending: null, skillsVersion: 2 };
  const notice = (message: string, retry = false) => {
    root.querySelector<HTMLElement>("[data-gd-notice]")!.textContent = message;
    root.querySelector<HTMLElement>("[data-gd-status]")!.hidden = !message;
    root.querySelector<HTMLElement>("[data-gd-retry]")!.hidden = !retry;
  };
  function showFailure(error: unknown) {
    failure = error;
    reportDiagnostic("gadget-document-submit", error);
    notice(
      error instanceof DocumentApiError
        ? error.status === 401
          ? context.t("common.applicationSessionExpired")
          : error.status === 404
            ? context.t("gadget.destinationUnavailable")
            : errorText(error.payload, context.t, "documents.unavailable")
        : context.t("documents.unavailable"),
      !(error instanceof DocumentApiError && [401, 403, 404].includes(error.status)),
    );
  }
  const open = async (id: string) =>
    access.navigate("/documents?" + new URLSearchParams({ project: scope, document: id }));
  function updateControls() {
    const value = draft(),
      locked = !!value.pending || busy;
    root.querySelector<HTMLButtonElement>("[data-gd-start]")!.disabled = busy;
    root.querySelector<HTMLButtonElement>("[data-gd-start]")!.setAttribute("aria-busy", String(busy));
    root.querySelector<HTMLButtonElement>("[data-gd-skills]")!.disabled = locked;
    root.querySelector<HTMLTextAreaElement>("textarea")!.disabled = locked;
    root.querySelector<HTMLButtonElement>("[data-gd-project]")!.disabled = locked;
    root.querySelector<HTMLButtonElement>("[data-gd-retry]")!.disabled = busy;
    skills?.setLocked(locked);
    const suggestions = root.querySelector<HTMLElement>("[data-gd-suggestions]");
    if (suggestions) {
      suggestions.hidden = scope === "personal" || !!value.prompt.trim() || !!value.pending;
      for (const button of suggestions.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy;
    }
  }
  function chooseSkills() {
    if (!skills) {
      const target = root.querySelector<HTMLElement>("[data-gd-selected]")!;
      skills = new CreationSkills(
        target,
        context.t,
        draft().selections,
        DOCUMENT_CREATION_CAPABILITIES,
        () => {
          const value = draft();
          if (!value.pending) {
            value.selections = skills!.read();
            store.save(value);
          }
        },
        () => notice(context.t("creation.skillLoadFailed")),
        "composer",
      );
    }
    updateControls();
    return skills;
  }
  const destination = createComposerDestination(
    root,
    () => context.t,
    access.projects,
    () => scope,
    () => busy || !!draft().pending,
    (project) => {
      const previous = draft();
      scope = project;
      epoch++;
      store = access.drafts(scope);
      if (!store.load()) store.save(previous);
      failure = null;
      render();
    },
  );

  function render() {
    disclosure?.dispose();
    destination.close();
    skills?.close();
    skills = null;
    const saved = draft();
    setMessageHtml(root, composerFrame(context.t, saved.prompt));
    disclosure = createComposerDisclosure(
      root.querySelector<HTMLFormElement>("form")!,
      context.t,
      access.identity,
      "entry:" + scope,
    );
    destination.mount();
    const textarea = root.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.oninput = () => {
      const value = draft();
      if (!value.pending) {
        value.prompt = textarea.value;
        store.save(value);
        updateControls();
      }
    };
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-gd-suggestion]"))
      button.onclick = () => {
        const key = button.dataset.gdSuggestion;
        if (!textarea.value.trim() && !busy && !draft().pending) {
          textarea.value = context.t(
            key === "article"
              ? "projects.promptArticle"
              : key === "plan"
                ? "projects.promptPlan"
                : "projects.promptNotes",
          );
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
        textarea.focus();
      };
    root.querySelector<HTMLButtonElement>("[data-gd-skills]")!.onclick = (event) =>
      chooseSkills().browse(event.currentTarget as HTMLElement);
    root.querySelector<HTMLButtonElement>("[data-gd-retry]")!.onclick = () => {
      if (!busy) void start();
    };
    root.querySelector("form")!.onsubmit = (event) => {
      event.preventDefault();
      if (!live || busy) return;
      void start();
    };
    textarea.onkeydown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        root.querySelector("form")!.requestSubmit();
      }
    };
    if (saved.selections.length) chooseSkills();
    destination.update();
    updateControls();
  }
  async function start() {
    busy = true;
    updateControls();
    const value = draft();
    if (!value.prompt.trim() && !value.pending) {
      busy = false;
      updateControls();
      root.querySelector("textarea")!.focus();
      return;
    }
    const project = scope,
      ticket = epoch;
    failure = null;
    const active = () => live && project === scope && ticket === epoch;
    try {
      if (!value.pending && !value.selections.length) {
        access.startTask(value.prompt, project);
        // The native transaction now owns acknowledgement, retries and its persisted draft.
        store.save({ ...value, prompt: "" });
        return;
      }
      notice(context.t("creation.creating"));
      await submission.submit({
        project,
        active,
        title: () =>
          project === "personal"
            ? context.t("creative.personal")
            : access.projects().find((p) => p.id === project)?.title || project,
        presentation: () => context,
        prompt: value.prompt,
        store,
        open,
        closed: () => {
          if (!live || project !== scope) return;
          root.querySelector<HTMLTextAreaElement>("textarea")!.value = draft().prompt;
          skills?.setSelected(draft().selections);
          notice("");
          updateControls();
          access.creationClosed?.();
        },
      });
      if (active()) notice("");
    } catch (error) {
      if (active()) showFailure(error);
    } finally {
      busy = false;
      if (live) updateControls();
    }
  }
  render();
  return {
    update(next: GadgetPresentation) {
      const changed = context.locale !== next.locale;
      context = next;
      disclosure?.refresh();
      refreshComposerFrame(root, context.t);
      destination.update();
      root.querySelector("[data-gd-retry]")!.textContent = context.t("gadget.retry");
      if (changed) skills?.setSelected(draft().selections);
      if (changed) destination.close();
      if (changed && failure) showFailure(failure);
    },
    async select(value: unknown) {
      if (
        !isRecord(value) ||
        !isRecord(value.reference) ||
        value.reference.registry !== "skills" ||
        !("packageId" in value.reference) ||
        draft().pending
      )
        return;
      const template = value as unknown as ManagedTemplate,
        ref = template.reference;
      if (ref.registry !== "skills") return;
      const next = draft();
      next.selections = selectCreationSkill(next.selections, {
        packageId: ref.packageId,
        id: ref.exportId,
        version: ref.version,
        digest: ref.digest,
        parameters: {},
      });
      store.save(next);
      chooseSkills().setSelected(next.selections);
    },
    dispose() {
      disclosure?.dispose();
      live = false;
      epoch++;
      request.abort();
      destination.dispose();
      skills?.close();
      submission.close();
    },
  };
}
