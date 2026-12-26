import {
  gadgetName,
  type GadgetInstance,
  type GadgetLayout,
  type GadgetManifest,
} from "../../shared/gadget/contracts.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import type { GadgetEditor } from "./editor.js";
import { gadgetIcon as codexIcon } from "./icons.js";
import { gadgetMessageId, gt, type GadgetMessage } from "./messages.js";
import type { GadgetFrame, GadgetMounts } from "./mounts.js";

interface GadgetWorkspacePresentation {
  layout: GadgetLayout;
  manifests: readonly GadgetManifest[];
  editing: boolean;
  canUndo: boolean;
  dirty: boolean;
  error: GadgetMessage | null;
  pending: boolean;
  ready: boolean;
  saving: boolean;
  device: "desktop" | "mobile";
  mobile: boolean;
  preview: boolean;
  selected: string | null;
}

/** Renders the layout and its controls without owning edit or server state. */
export class GadgetWorkspaceView {
  readonly root = document.createElement("section");
  private readonly header = document.createElement("header");
  private readonly canvas = document.createElement("div");
  private readonly panel = document.createElement("div");
  private readonly feedback = document.createElement("p");
  private readonly controls = document.createElement("div");
  private noticeMessage: GadgetMessage | null = null;

  constructor(
    private readonly t: Translate,
    private readonly locale: () => string,
  ) {
    this.root.className = "gadget-workspace";
    this.header.className = "gadget-workspace-heading";
    this.canvas.className = "gadget-canvas";
    this.panel.className = "gadget-editor-slot";
    this.feedback.className = "gadget-feedback";
    this.feedback.setAttribute("role", "status");
    this.controls.className = "gadget-mobile-tools";
    const area = document.createElement("div");
    area.className = "gadget-workspace-area";
    area.append(this.canvas, this.panel);
    this.root.append(this.header, this.feedback, area, this.controls);
  }

  notice(message: GadgetMessage) {
    this.noticeMessage = message;
    this.paintNotice(message);
  }

  private paintNotice(message: GadgetMessage | null) {
    if (message) localizeText(this.feedback, gadgetMessageId(message), undefined, this.t);
    else setOpaqueText(this.feedback, "");
  }

  failure(id: string, item: GadgetFrame, code: GadgetMessage, retry: boolean) {
    setMessageHtml(
      item.body,
      `<div class="gadget-error" role="status">${codexIcon(code === "forbidden" ? "lockKeyhole" : "circleAlert")}<p>${e(gt(this.t, code))}</p>${retry ? this.button("retry-widget", "retry", "rotateCw", false, false, `data-id="${id}"`) : ""}</div>`,
    );
  }

  private button(action: string, label: GadgetMessage, icon = "", primary = false, disabled = false, attrs = "") {
    return `<button type="button" class="wb-button ${primary ? "primary" : ""}" data-gw="${action}" aria-label="${e(gt(this.t, label))}" title="${e(gt(this.t, label))}" ${disabled ? "disabled" : ""} ${attrs}>${icon ? codexIcon(icon) : ""}<span>${gt(this.t, label)}</span></button>`;
  }
  render(state: GadgetWorkspacePresentation, mounts: GadgetMounts, editor: GadgetEditor, preserveControls: boolean) {
    const edit = state.editing && !state.preview;
    this.root.classList.toggle("is-editing", edit);
    this.root.classList.toggle("is-mobile-preview", innerWidth >= 768 && state.editing && state.device === "mobile");
    this.root.classList.toggle("has-panel", edit && editor.open && innerWidth >= 1050);
    this.root.style.setProperty("--gadget-gap", state.layout.density === "compact" ? "14px" : "20px");
    setMessageHtml(
      this.header,
      state.editing
        ? `<div><h1>${gt(this.t, "customize")}</h1><small>${gt(this.t, "gridHelp")}</small></div><div class="gadget-heading-actions"><div class="gadget-device">${this.button("device", "pc", "monitor", false, false, 'data-value="desktop"')}${this.button("device", "mobile", "smartphone", false, false, 'data-value="mobile"')}</div>${this.button("library", "addWidget", "plus", false, state.pending)}${this.button("undo", "undo", "undo2", false, !state.canUndo || state.pending)}${this.button("preview", state.preview ? "edit" : "preview", "eye", false, state.pending)}${this.button("cancel", "cancel", "", false, state.pending)}${this.button("save", state.saving ? "saving" : state.pending ? "retry" : innerWidth < 768 ? "done" : "save", "", true, state.saving)}</div>`
        : `<div><h1>${gt(this.t, "headline")}</h1></div><div class="gadget-heading-actions gadget-workspace-actions"><a class="wb-button" href="/create?view=activity" data-gw="activity" aria-label="${e(this.t("creation.activityTitle"))}" title="${e(this.t("creation.activityTitle"))}">${codexIcon("clock")}<span>${e(this.t("creation.activityTitle"))}</span></a>${this.button("customize", "customize", "layout", false, !state.ready)}</div>`,
    );
    if (state.error) {
      setOpaqueText(this.feedback, "");
      setMessageHtml(
        this.feedback,
        `${e(gt(this.t, state.error))} ${state.error === "conflict" ? this.button("reload-saved", "loadSaved") : state.pending ? "" : this.button("retry-load", "retry")}`,
      );
    } else if (!state.ready) this.paintNotice(null);
    else if (state.editing) this.paintNotice(state.dirty ? "unsaved" : "layoutHelp");
    else this.paintNotice(this.noticeMessage);
    let items = (state.ready ? state.layout.items : []).filter((i) => i.visible[state.mobile ? "mobile" : "desktop"]);
    if (state.mobile)
      items = items.toSorted((a, b) => state.layout.mobileOrder.indexOf(a.id) - state.layout.mobileOrder.indexOf(b.id));
    const present = new Set(items.map((i) => i.id));
    mounts.retain(present);
    const placeholder = this.canvas.querySelector(".gadget-empty-canvas");
    placeholder?.remove();
    const loading = !state.ready && !state.error;
    this.canvas.setAttribute("aria-busy", String(loading));
    const skeleton = this.canvas.querySelector(".gadget-layout-placeholder");
    if (!loading) skeleton?.remove();
    else if (!skeleton) {
      const preview = document.createElement("div");
      preview.className = "gadget-layout-placeholder";
      preview.setAttribute("role", "status");
      preview.setAttribute("aria-label", gt(this.t, "loading"));
      for (let i = 0; i < 3; i++) preview.append(document.createElement("div"));
      this.canvas.append(preview);
    }
    if (state.ready && !items.length) {
      const empty = document.createElement("div");
      empty.className = "gadget-empty-canvas";
      setMessageHtml(
        empty,
        `<strong>${gt(this.t, "emptyCanvas")}</strong><p>${gt(this.t, "emptyCanvasHint")}</p>${this.button(state.editing ? "library" : "customize", "addWidget", "plus")}`,
      );
      this.canvas.append(empty);
    }
    items.forEach((item, index) => this.renderInstance(item, index, edit, state, mounts));
    this.panel.hidden = !edit;
    if (edit) {
      if (!preserveControls) editor.render(this.panel);
    } else this.panel.replaceChildren();
    setMessageHtml(
      this.controls,
      state.editing
        ? this.button("library", "addWidget", "plus", false, state.pending) +
            this.button("layout", "layoutSettings", "slidersHorizontal", false, state.pending) +
            this.button("preview", state.preview ? "edit" : "preview", "eye", false, state.pending)
        : "",
    );
  }
  private renderInstance(
    instance: GadgetInstance,
    index: number,
    edit: boolean,
    state: GadgetWorkspacePresentation,
    mounts: GadgetMounts,
  ) {
    const mounted = mounts.ensure(instance.id),
      manifest = state.manifests.find((m) => m.id === instance.gadget);
    const { element } = mounted;
    element.dataset.gadgetTypeId = instance.gadget;
    element.classList.toggle("is-selected", state.selected === instance.id);
    Object.entries({
      "--gadget-x": instance.x + 1,
      "--gadget-y": instance.y + 1,
      "--gadget-w": instance.w,
      "--gadget-h": instance.h,
    }).forEach(([k, v]) => element.style.setProperty(k, String(v)));
    const title = instance.title || (manifest ? gadgetName(manifest.title, this.locale()) : instance.gadget);
    element.setAttribute("aria-label", title);
    const heading = element.querySelector<HTMLElement>(".gadget-instance-heading")!;
    setMessageHtml(
      heading,
      `${edit ? `<button class="icon-button gadget-handle" draggable="true" data-gadget-handle="${instance.id}" aria-label="${e(gt(this.t, "move") + ": " + title)}" title="${gt(this.t, "keyboardHint")}">${codexIcon("gripVertical")}</button>` : manifest ? `<span class="gadget-heading-icon">${codexIcon(manifest.icon)}</span>` : ""}<h2 data-i18n-ignore>${e(title)}</h2>${edit ? `<span class="gadget-order-tools">${this.button("up", "moveUp", "chevronUp", false, state.layout.mobileOrder[0] === instance.id, `data-id="${instance.id}"`)}${this.button("down", "moveDown", "chevronDown", false, state.layout.mobileOrder.at(-1) === instance.id, `data-id="${instance.id}"`)}</span>${this.button("config", "widgetSettings", "slidersHorizontal", false, state.pending, `data-id="${instance.id}"`)}${this.button("remove", "remove", "x", false, state.pending, `data-id="${instance.id}"`)}` : manifest ? `<button type="button" class="icon-button gadget-help" title="${e(gadgetName(manifest.description, this.locale()))}" aria-label="${e(gadgetName(manifest.description, this.locale()))}">${codexIcon("circleHelp")}</button>` : ""}`,
    );
    element.querySelector(".gadget-resize")?.remove();
    if (edit) {
      const resize = document.createElement("button");
      resize.type = "button";
      resize.className = "gadget-resize";
      resize.dataset.gadgetResize = instance.id;
      resize.setAttribute("aria-label", gt(this.t, "resize"));
      resize.innerHTML = codexIcon("expand");
      element.append(resize);
    }
    if (this.canvas.children[index] !== element) this.canvas.insertBefore(element, this.canvas.children[index] ?? null);
    if (!manifest || instance.configVersion !== manifest.configVersion) {
      mounts.fail(instance.id, manifest ? "incompatible" : "missing", false);
      return;
    }
    mounts.update(instance, manifest);
  }
}
