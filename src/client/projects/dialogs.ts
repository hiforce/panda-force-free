import type { ProductProject } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { findElement, requireElement } from "../core/dom.js";
import { hasJsonErrorStatus } from "../core/http-json.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { bindProjectMemberPicker } from "./member-picker.js";

import { openProjectAssociation } from "./association-dialog.js";

type ProjectView = DataView<ProductProject>;

function offerProjectReload({
  dialog,
  catalog,
  projectId,
  t,
  isCurrent,
  edit,
  reportError,
}: {
  dialog: HTMLDialogElement;
  catalog: Pick<BusinessProjects, "get" | "load">;
  projectId: string;
  t: Translate;
  isCurrent: () => boolean;
  edit: (project: ProjectView) => Promise<void>;
  reportError: (reason: unknown) => void;
}) {
  if (findElement(".project-reload", dialog)) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "wb-button project-reload";
  localizeText(button, "projects.reloadLatestProjectDetails", undefined, t);
  button.onclick = async () => {
    button.disabled = true;
    try {
      await catalog.load();
      if (!isCurrent()) return;
      const latest = catalog.get(projectId);
      if (latest) await edit(latest);
      else reportError({ messageId: "errors.projectNotFound" });
    } catch (reason) {
      if (isCurrent()) reportError(reason);
    } finally {
      button.disabled = false;
    }
  };
  dialog.append(button);
}

function canReloadProject(reason: unknown) {
  return (
    hasJsonErrorStatus(reason, 409) &&
    "messageId" in reason &&
    reason.messageId === "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain"
  );
}

export function createProjectDialogs({
  catalog,
  t,
  onSaved,
  onAssigned,
}: {
  catalog: BusinessProjects;
  t: Translate;
  onSaved: (project: ProductProject) => void;
  onAssigned?: () => void;
}) {
  const modal = new ModalDialog("workbench-dialog project-dialog", { id: "projectDialog" });
  const { element: dialog } = modal;
  let generation = 0;
  function open(title: MessageId, body: string) {
    const opened = ++generation;
    const returnFocus = document.activeElement;
    setMessageHtml(
      dialog,
      `<header><h2>${messageHtml(title, undefined, t)}</h2><button type="button" class="wb-button" data-project-close>${messageHtml("common.close", undefined, t)}</button></header>${body}<p class="project-error" role="alert" hidden></p>`,
    );
    requireElement("[data-project-close]", dialog).onclick = () => dialog.close();
    modal.show({ returnFocus });
    return () => dialog.open && generation === opened;
  }
  function error(reason: unknown) {
    const el = findElement(".project-error", dialog);
    if (el) {
      el.hidden = false;
      const messageId =
        isRecord(reason) && isMessageId(reason.messageId) ? reason.messageId : "errors.couldNotUpdateProject";
      localizeText(el, messageId, isRecord(reason) && isRecord(reason.messageArgs) ? reason.messageArgs : undefined, t);
      el.tabIndex = -1;
      el.scrollIntoView({ block: "nearest" });
      el.focus({ preventScroll: true });
    }
  }
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    generation++;
    modal.restoreFocus({ preventScroll: false });
  });
  async function edit(project: ProjectView | null = null) {
    if (!catalog.ready) await catalog.load();
    const revision = catalog.revision;
    const operationId = crypto.randomUUID();
    const current = open(
      project ? "common.editProject" : "common.createProject",
      `<form id="projectForm" class="project-form">
      <label for="projectNameInput">${messageHtml("projects.projectName", undefined, t)}</label><input id="projectNameInput" name="projectName" required maxlength="100" autocomplete="off" value="${escape(project?.name || "")}">
      <label for="projectCodeInput">${messageHtml("projects.projectCode", undefined, t)}</label><input id="projectCodeInput" name="code" required minlength="2" maxlength="64" autocomplete="off" spellcheck="false" ${project?.workspace || project?.canManageMembers ? "readonly" : ""} value="${escape(project?.code || "")}"><p class="wb-help">${messageHtml(project?.workspace || project?.canManageMembers ? "projects.workspaceCodeLocked" : "projects.workspaceCodeHelp", undefined, t)}</p>
      <label for="projectDescriptionInput">${messageHtml("projects.descriptionOptional", undefined, t)}</label><textarea id="projectDescriptionInput" name="description" maxlength="2000" rows="4">${escape(project?.description || "")}</textarea>
      <fieldset class="project-member-picker" data-project-members ${project ? "hidden" : ""}>
        <legend>${messageHtml("projects.projectMembers", undefined, t)}</legend>
        <p class="wb-help">${messageHtml("projects.projectMembersHint", undefined, t)}</p>
        <p class="wb-help" data-project-legacy-members hidden>${messageHtml("projects.legacyProjectMembersHint", undefined, t)}</p>
        <label class="wb-field project-owner-field" data-project-owner-field hidden><span>${messageHtml("projects.legacyProjectOwnerHint", undefined, t)}</span><select data-project-owner-picker></select></label>
        <div class="project-session-picker" data-project-member-list></div>
        <p class="wb-help" data-project-member-status role="status"></p>
        <button type="button" class="wb-button" data-project-member-retry hidden>${messageHtml("common.retry", undefined, t)}</button>
        ${project ? `<button type="button" class="wb-button" data-project-member-save hidden>${messageHtml("projects.saveProjectMembers", undefined, t)}</button>` : ""}
      </fieldset>
      <footer><button type="submit" class="wb-button primary">${messageHtml(project ? "common.saveProject" : "common.createProject", undefined, t)}</button></footer></form>`,
    );
    requireElement("#projectNameInput", dialog).focus();
    const selectedMembers = bindProjectMemberPicker(dialog, catalog, t, current, project?.id);
    requireElement("form", dialog).onsubmit = async (event) => {
      event.preventDefault();
      const form = requireElement("form", dialog),
        submit = requireElement('button[type="submit"]', form);
      submit.disabled = true;
      try {
        const fields = new FormData(form);
        const saved = await catalog.save({
          name: String(fields.get("projectName") ?? ""),
          code: String(fields.get("code") ?? ""),
          description: String(fields.get("description") ?? ""),
          ...(project ? { id: project.id, revision } : { operationId, members: selectedMembers() }),
        });
        if (!current()) return;
        dialog.close();
        onSaved(saved);
      } catch (reason) {
        if (!current()) return;
        error(reason);
        if (project && canReloadProject(reason))
          offerProjectReload({
            dialog,
            catalog,
            projectId: project.id,
            t,
            isCurrent: current,
            edit,
            reportError: error,
          });
      } finally {
        submit.disabled = false;
      }
    };
  }
  const associate = (projectId: string | null, sessionIds: readonly string[] | null = null) =>
    openProjectAssociation({ dialog, catalog, t, open, onAssigned, error }, projectId, sessionIds);
  return { edit, associate };
}
