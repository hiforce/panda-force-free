import type { ProjectMemberOptions } from "../../shared/content-access.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { closestElement, findElement, requireElement } from "../core/dom.js";
import { hasJsonErrorStatus } from "../core/http-json.js";
import { localizeText, messageHtml, setMessageHtml, setOpaqueText } from "../i18n/index.js";

function renderMembers(
  list: HTMLElement,
  t: Translate,
  owner: string,
  changes: ReadonlyMap<string, boolean>,
  snapshot?: ProjectMemberOptions,
) {
  setMessageHtml(
    list,
    (snapshot?.members || [])
      .map(({ id, username, selected, creator }) => {
        const locked = creator || (snapshot?.chooseOwner && id === owner);
        return `<label class="project-session-option project-member-option"><input type="checkbox" value="${escape(id)}" ${locked || (changes.get(id) ?? selected) ? "checked" : ""} ${locked ? "disabled" : ""}><span><strong data-i18n-ignore>${escape(username)}</strong>${locked ? `<small>${messageHtml("projects.projectOwner", undefined, t)}</small>` : ""}</span></label>`;
      })
      .join(""),
  );
}

function renderOwner(ownerPicker: HTMLSelectElement, t: Translate, snapshot: ProjectMemberOptions) {
  const previousOwner = ownerPicker.value;
  const empty = document.createElement("option");
  empty.value = "";
  localizeText(empty, "projects.chooseLegacyProjectOwner", undefined, t);
  ownerPicker.replaceChildren(empty);
  if (snapshot.chooseOwner) {
    for (const member of snapshot.members) {
      const option = document.createElement("option");
      option.value = member.id;
      setOpaqueText(option, member.username);
      ownerPicker.append(option);
    }
    ownerPicker.value = snapshot.members.some(({ id }) => id === previousOwner) ? previousOwner : "";
  }
}

/** Keeps unsaved membership choices scoped to one open project dialog. */
export function bindProjectMemberPicker(
  dialog: HTMLDialogElement,
  catalog: Pick<BusinessProjects, "projectMembers" | "saveProjectMembers">,
  t: Translate,
  current: () => boolean,
  projectId?: string,
) {
  const root = requireElement("fieldset[data-project-members]", dialog);
  const list = requireElement("[data-project-member-list]", root);
  const status = requireElement("[data-project-member-status]", root);
  const retry = requireElement("button[data-project-member-retry]", root);
  const save = findElement("button[data-project-member-save]", root);
  const legacyNotice = requireElement("[data-project-legacy-members]", root);
  const ownerField = requireElement("[data-project-owner-field]", root);
  const ownerPicker = requireElement("select[data-project-owner-picker]", root);
  const changes = new Map<string, boolean>();
  let snapshot: ProjectMemberOptions | undefined,
    busy = false;
  const notice = (id: MessageId | null) => {
    if (id) localizeText(status, id, undefined, t);
    else status.textContent = "";
  };
  const selected = () =>
    (snapshot?.members || [])
      .filter((member) => !member.creator && (changes.get(member.id) ?? member.selected))
      .map((member) => member.id);
  function render(snapshot: ProjectMemberOptions) {
    root.hidden = !snapshot.editable;
    legacyNotice.hidden = !snapshot.legacy;
    ownerField.hidden = !snapshot.chooseOwner;
    renderOwner(ownerPicker, t, snapshot);
    renderMembers(list, t, ownerPicker.value, changes, snapshot);
    if (save) {
      save.hidden = snapshot.revision === null;
      localizeText(
        save,
        snapshot.legacy ? "projects.enableProjectMembers" : "projects.saveProjectMembers",
        undefined,
        t,
      );
    }
  }
  function setBusy(value: boolean) {
    busy = value;
    root.disabled = value;
    if (save)
      save.disabled =
        value ||
        !retry.hidden ||
        (!snapshot?.legacy && !changes.size) ||
        Boolean(snapshot?.chooseOwner && !ownerPicker.value);
  }
  ownerPicker.onchange = () => {
    renderMembers(list, t, ownerPicker.value, changes, snapshot);
    setBusy(false);
  };
  async function load() {
    setBusy(true);
    retry.hidden = true;
    notice("projects.loadingProjectMembers");
    try {
      const result = await catalog.projectMembers(projectId);
      if (!current()) return;
      snapshot = result;
      for (const [id, checked] of changes)
        if (!snapshot.members.some((member) => member.id === id && member.selected !== checked)) changes.delete(id);
      render(snapshot);
      notice(!projectId && !snapshot.members.length ? "projects.noOtherProjectMembers" : null);
    } catch {
      if (!current()) return;
      root.hidden = false;
      notice("projects.projectMembersUnavailable");
      retry.hidden = false;
    } finally {
      if (current()) setBusy(false);
    }
  }
  retry.onclick = () => void load();
  list.onchange = (event) => {
    const checkbox = closestElement('input[type="checkbox"]', event.target);
    if (!checkbox || !snapshot || busy) return;
    const member = snapshot.members.find(({ id }) => id === checkbox.value);
    if (!member || member.creator) return;
    if (member.selected === checkbox.checked) changes.delete(member.id);
    else changes.set(member.id, checkbox.checked);
    if (retry.hidden) notice(null);
    setBusy(false);
  };
  if (save)
    save.onclick = async () => {
      if (busy || !projectId || snapshot?.revision == null || save.disabled) return;
      setBusy(true);
      notice("projects.savingProjectMembers");
      try {
        const result = await catalog.saveProjectMembers(
          projectId,
          snapshot.revision,
          selected(),
          snapshot.chooseOwner ? ownerPicker.value : undefined,
        );
        if (!current()) return;
        snapshot = result;
        changes.clear();
        render(snapshot);
        root.hidden = false;
        notice("projects.projectMembersSaved");
      } catch (reason) {
        if (!current()) return;
        const stale = hasJsonErrorStatus(reason, 409);
        retry.hidden = !stale;
        notice(stale ? "projects.projectMembersChanged" : "projects.projectMembersSaveFailed");
      } finally {
        if (current()) setBusy(false);
      }
    };
  void load();
  return selected;
}
