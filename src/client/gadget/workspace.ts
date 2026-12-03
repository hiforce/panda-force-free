import { GadgetClient } from "../../gadget/sdk/client.js";
import type { GadgetLayout } from "../../shared/gadget/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { request } from "../core/http-client.js";
import { setMessageHtml } from "../i18n/index.js";
import type { ClientGadgetRegistry } from "./contracts.js";
import { GadgetDataBudget } from "./data.js";
import { GadgetEditor } from "./editor.js";
import { GadgetEvents } from "./events.js";
import { GadgetLayoutDraft, gadgetErrorCode } from "./layout-draft.js";
import { gt } from "./messages.js";
import { GadgetMounts } from "./mounts.js";
import { bindGadgetMovement } from "./movement.js";
import { GadgetWorkspaceView } from "./workspace-view.js";

export class GadgetWorkspace {
  private readonly view: GadgetWorkspaceView;
  private readonly draft: GadgetLayoutDraft;
  private readonly budget = new GadgetDataBudget();
  private readonly editor: GadgetEditor;
  private readonly mounts: GadgetMounts;
  private readonly confirm = document.createElement("dialog");
  private visible = false;
  private preview = false;
  private device: "desktop" | "mobile" = "desktop";
  private selected: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly t: Translate,
    locale: () => string,
    registry: ClientGadgetRegistry,
    capabilities: ReadonlyMap<string, unknown>,
    private readonly navigate: (path: string) => void,
  ) {
    const api = new GadgetClient("", request as typeof fetch);
    this.view = new GadgetWorkspaceView(t, locale);
    this.draft = new GadgetLayoutDraft(api, registry.catalog(), {
      changed: () => this.refresh(),
      adopted: (source) => {
        this.resetEditor();
        if (source === "save") this.view.notice("saved");
      },
    });
    this.mounts = new GadgetMounts({
      t,
      locale,
      registry,
      api,
      budget: this.budget,
      events: new GadgetEvents(),
      capabilities,
      navigate,
      notice: (message) => this.view.notice(message),
      code: gadgetErrorCode,
      failure: (id, frame, code, retry) => this.view.failure(id, frame, code, retry),
    });
    const owner = this;
    this.editor = new GadgetEditor({
      t,
      locale,
      catalog: () => this.draft.manifests,
      layout: () => this.draft.layout,
      change: (run, preserve) => this.change(run, preserve),
      get selected() {
        return owner.selected;
      },
      set selected(value) {
        owner.selected = value;
      },
      render: () => this.render(),
      notice: (message) => this.view.notice(message),
      confirmRestore: () => this.confirmAction("restore"),
    });
    const { root } = this.view;
    root.addEventListener("click", (event) => this.click(event));
    root.addEventListener("input", (event) => this.editor.input(event));
    root.addEventListener("change", (event) => this.editor.changed(event));
    this.confirm.className = "workbench-dialog gadget-confirm";
    document.body.append(this.confirm);
    bindGadgetMovement({
      root,
      editing: () => this.draft.editing && !this.preview && !this.draft.pending,
      mobile: () => this.mobile,
      layout: () => this.draft.layout,
      manifest: (id) => this.draft.manifests.find((manifest) => manifest.id === id),
      change: (run) => this.change(run),
      add: (id, x, y) => this.editor.add(id, x, y),
      render: () => this.render(),
    });
    window.addEventListener("resize", () => this.refresh());
    window.addEventListener("panda-force:appearance-changed", () => this.refresh());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.refresh();
    });
    window.addEventListener("beforeunload", (event) => {
      if (this.draft.dirty || this.draft.pending) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
  }

  private get mobile() {
    return innerWidth < 768 || (this.draft.editing && this.device === "mobile");
  }

  show(host: HTMLElement) {
    const { root } = this.view;
    if (root.parentElement !== host) host.replaceChildren(root);
    this.visible = true;
    this.render();
    if (!this.draft.ready && !this.draft.loading) void this.draft.load();
    this.schedule();
  }

  hide() {
    this.visible = false;
    this.editor.close();
    this.confirm.close();
    this.draft.cancelReads();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.mounts.clear();
  }

  refresh() {
    if (this.visible) this.render();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.visible && !document.hidden) this.render();
      if (this.visible) this.schedule();
    }, 60000);
  }

  private change(edit: (layout: GadgetLayout) => void, preserveControl = false) {
    this.renderChange(this.draft.change(edit), preserveControl);
  }

  private renderChange(result: ReturnType<GadgetLayoutDraft["change"]>, preserveControl = false) {
    if (result === "ignored") return;
    if (result === "invalid") this.view.notice("invalidInput");
    this.render(preserveControl);
  }

  private start() {
    if (!this.draft.start()) return;
    this.preview = false;
    this.device = innerWidth < 768 ? "mobile" : "desktop";
    this.editor.open = innerWidth >= 1050;
    this.render();
  }

  private resetEditor() {
    this.preview = false;
    this.editor.close();
  }

  private discard() {
    if (!this.draft.discard()) return;
    this.resetEditor();
    this.render();
  }

  private confirmAction(kind: "restore" | "cancel" | "reload") {
    setMessageHtml(
      this.confirm,
      `<header class="wb-page-heading"><h2>${gt(this.t, kind === "restore" ? "restoreTitle" : kind === "reload" ? "loadSaved" : "discardTitle")}</h2></header><p>${gt(this.t, kind === "restore" ? "restoreHint" : "discardBody")}</p><footer><button type="button" class="wb-button" data-confirm-cancel>${gt(this.t, "continueEdit")}</button><button type="button" class="wb-button primary" data-confirm-yes>${gt(this.t, kind === "restore" ? "restore" : kind === "reload" ? "loadSaved" : "discard")}</button></footer>`,
    );
    this.confirm.querySelector<HTMLButtonElement>("[data-confirm-cancel]")!.onclick = () => this.confirm.close();
    this.confirm.querySelector<HTMLButtonElement>("[data-confirm-yes]")!.onclick = () => {
      this.confirm.close();
      if (kind === "restore") this.renderChange(this.draft.restore());
      else if (kind === "reload") void this.draft.reload();
      else this.discard();
    };
    this.confirm.showModal();
  }

  private click(event: Event) {
    this.editor.click(event);
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-gw]") : null;
    if (!target) return;
    switch (target.dataset.gw) {
      case "customize":
        this.start();
        break;
      case "activity":
        event.preventDefault();
        this.navigate("/create?view=activity");
        break;
      case "save":
        void this.draft.save();
        break;
      case "cancel":
        if (this.draft.pending) return;
        if (this.draft.dirty) this.confirmAction("cancel");
        else this.discard();
        break;
      case "library":
        this.editor.show("library");
        break;
      case "layout":
        this.editor.show("layout");
        break;
      case "preview":
        this.preview = !this.preview;
        if (this.preview) this.editor.close();
        this.render();
        break;
      case "device":
        this.device = target.dataset.value === "mobile" ? "mobile" : "desktop";
        this.render();
        break;
      case "undo":
        if (this.draft.undo()) this.render();
        break;
      case "retry-load":
        void this.draft.load();
        break;
      case "reload-saved":
        this.confirmAction("reload");
        break;
      default:
        this.widgetAction(target.dataset.gw, target.dataset.id);
    }
  }

  private widgetAction(action: string | undefined, id: string | undefined) {
    if (!id) return;
    if (action === "config") {
      this.selected = id;
      this.editor.show("config");
    } else if (action === "remove") this.editor.remove(id);
    else if (action === "up" || action === "down") this.editor.order(id, action === "up" ? -1 : 1);
    else if (action === "retry-widget") {
      const instance = this.draft.layout.items.find((item) => item.id === id);
      if (!instance) return;
      this.budget.invalidate(instance.gadget);
      this.mounts.remove(id);
      this.render();
    }
  }

  private render(preserveControl = false) {
    if (!this.visible) return;
    const { layout, manifests, editing, pending, saving, ready, dirty, error, canUndo } = this.draft;
    this.view.render(
      {
        layout,
        manifests,
        editing,
        pending,
        saving,
        ready,
        dirty,
        error,
        canUndo,
        device: this.device,
        mobile: this.mobile,
        preview: this.preview,
        selected: this.selected,
      },
      this.mounts,
      this.editor,
      preserveControl,
    );
  }
}
