import { harnessId } from "../../shared/engine/session-reference.js";
import type { SessionWorkspaceOptions, SessionWorkspaceView } from "../contracts/session-workspace.js";
import { requireElement } from "../core/dom.js";
import { localizeAttribute, localizeText, setOpaqueText } from "../i18n/index.js";
import type { createSessionWorkspaceView } from "./view.js";

type Surface = ReturnType<typeof createSessionWorkspaceView>;
type LayoutPorts = Pick<SessionWorkspaceOptions, "t" | "layoutChanged" | "renderSections">;

/** Places application-owned controls in the session shell without recreating them. */
export class SessionWorkspaceChrome {
  private readonly permissionsHome = document.createComment(
    "Session settings return here outside the desktop inspector",
  );
  private readonly goalHome = document.createComment("Goal status return location");
  private readonly detailsHome = document.createComment("Session actions return to legacy summary outside a session");
  private readonly details = requireElement("#summarySessionName").closest("section");
  private controlLocation = "";

  constructor(
    private readonly surface: Surface,
    private readonly ports: LayoutPorts,
  ) {
    requireElement("#permissionPicker").before(this.permissionsHome);
    requireElement("#goalStatus").before(this.goalHome);
    this.details?.before(this.detailsHome);
  }

  render(view: SessionWorkspaceView, active: boolean, available: boolean, desktop: boolean) {
    const body = document.body.classList;
    const changed = body.contains("session-layout") !== active;
    body.toggle("session-layout", active);
    if (changed) this.ports.layoutChanged();
    const { info, actions, summary, inspector, renderProject } = this.surface;
    const creation = active && view.contextKind === "creation";
    info.hidden = summary.hidden = !available;
    actions.hidden = !available || creation;
    body.toggle("creation-entry-layout", creation && !available);
    const extension = requireElement("#sessionDomainSections");
    extension.hidden = !creation;
    if (creation) this.ports.renderSections?.(extension);
    else if (extension.childNodes.length) extension.replaceChildren();
    for (const button of inspector.querySelectorAll<HTMLElement>('[data-session-action="permissions"]'))
      button.hidden = creation;
    requireElement("#permissionPicker").hidden = creation;
    requireElement("#queueButton").hidden = true;
    renderProject(view, creation);
    for (const [id, controls] of [
      ["#modelButton", "modelMenu"],
      ["#modeButton", "permissionMenu"],
    ] as const) {
      const button = requireElement(id);
      button.setAttribute("aria-haspopup", active || controls === "modelMenu" ? "dialog" : "menu");
      button.setAttribute("aria-controls", active ? "sessionSettingsDialog" : controls);
    }
    this.placeControls(available, desktop);
    requireElement("#sessionMemoryActions").hidden =
      !available ||
      !harnessId(view.id) ||
      !view.project ||
      view.project.id === "personal" ||
      view.memoryPrivate === true;
    if (active) this.renderLabels(view, creation);
  }

  private placeControls(active: boolean, desktop: boolean) {
    const location = active && desktop ? "inspector" : "composer";
    if (location !== this.controlLocation) {
      this.controlLocation = location;
      const controls = [requireElement("#permissionPicker"), requireElement("#modelPicker")];
      if (location === "inspector") requireElement("#sessionConfiguration").append(...controls);
      else this.permissionsHome.after(...controls);
    }
    const goal = requireElement("#goalStatus");
    if (active) {
      const goalSlot = requireElement("#sessionGoalSlot");
      if (goal.parentElement !== goalSlot) goalSlot.append(goal);
      const actions = requireElement("#sessionActionsContent");
      if (this.details && this.details.parentElement !== actions) actions.append(this.details);
    } else {
      if (goal.parentNode !== this.goalHome.parentNode) this.goalHome.after(goal);
      if (this.details && this.details.parentNode !== this.detailsHome.parentNode) this.detailsHome.after(this.details);
    }
  }

  private renderLabels(view: SessionWorkspaceView, creation: boolean) {
    const { t } = this.ports;
    for (const attribute of ["aria-label", "title"]) {
      localizeAttribute(this.surface.info, attribute, "sessionview.open", undefined, t);
      localizeAttribute(this.surface.actions, attribute, "sessionview.sessionActions", undefined, t);
    }
    const title = requireElement("#threadTitle");
    if (view.title) setOpaqueText(title, view.title);
    else localizeText(title, "common.newSession", undefined, t);
    title.title = view.title;
    const folder = requireElement("#sessionWorkingFolder");
    setOpaqueText(folder, view.cwd || t("common.noWorkingFolder"));
    folder.title = view.cwd;
    setOpaqueText(requireElement("#sessionMirrorModel"), view.modelLabel);
    setOpaqueText(requireElement("#sessionMirrorEffort"), view.effortLabel);
    setOpaqueText(requireElement("#sessionMirrorPermission"), view.permissionLabel);
    if (creation) {
      setOpaqueText(requireElement("#modelLabel"), view.modelLabel);
      setOpaqueText(requireElement("#effortLabel"), view.effortLabel);
      for (const attribute of ["aria-label", "title"])
        localizeAttribute(
          requireElement("#modelButton"),
          attribute,
          "common.modelAndReasoningSetting",
          { model: view.modelLabel, level: view.effortLabel },
          t,
        );
    }
  }
}
