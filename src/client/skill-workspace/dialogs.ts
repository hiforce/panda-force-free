import type { Translate } from "../../shared/i18n/messages.js";
import { defaultSkillWorkspace } from "../../shared/skill-workspace/model.js";
import { isSupportedLocale } from "../../shared/i18n/locale-policy.js";
import { setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { captureRenderFocus, restoreRenderFocus } from "../ui/render-focus.js";
import type { SkillWorkspaceClient } from "./client.js";
import {
  categorize,
  dialogAction,
  pinCategory,
  saveCategory,
  type DialogCommand,
  type DialogOutcome,
} from "./dialog-commands.js";
import { workspaceDialogView, type WorkspaceDialogMode } from "./dialog-views.js";
import { showWorkspaceNotice } from "./notice.js";

interface SkillDialogOptions {
  selected(): string;
  navigate(id: string): void;
  openSkill(key: string): void;
}

interface DialogReceipt {
  mode: WorkspaceDialogMode;
  operationId: string;
  after: DialogOutcome;
}

const availableWhileSaving = new Set(["close", "retry", "categories"]);

function findOpener(opener: Element | null): HTMLElement | null {
  if (!(opener instanceof HTMLElement)) return null;
  if (opener.isConnected) return opener;
  const action = opener.dataset.skillsAction;
  if (!action) return null;
  const candidates = document.querySelectorAll<HTMLElement>(
    `.skills-workspace [data-skills-action="${CSS.escape(action)}"]`,
  );
  return [...candidates].find((element) => element.getClientRects().length) ?? null;
}

class SkillWorkspaceDialogs {
  private readonly modal = new ModalDialog("workbench-dialog skills-config-dialog", { id: "skillWorkspaceDialog" });
  private readonly dialog = this.modal.element;
  private mode: WorkspaceDialogMode | null = null;
  private receipt?: DialogReceipt;
  private renderedRevision = -1;

  constructor(
    private readonly t: Translate,
    private readonly client: SkillWorkspaceClient,
    private readonly options: SkillDialogOptions,
  ) {
    this.dialog.setAttribute("aria-labelledby", "skillWorkspaceDialogTitle");
    this.modal.interceptCancel(() => this.close());
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open && this.mode) this.close();
    });
    this.dialog.addEventListener("input", (event) => this.input(event));
    this.dialog.addEventListener("change", (event) => this.change(event));
    this.dialog.addEventListener("submit", (event) => this.submit(event));
    this.dialog.addEventListener("click", (event) => this.click(event));
    client.subscribe(() => this.sync());
  }

  open(mode: WorkspaceDialogMode) {
    const opener = document.activeElement;
    this.show(mode);
    if (!this.dialog.open) this.modal.show({ returnFocus: () => findOpener(opener) });
    this.controls();
  }

  close() {
    this.mode = null;
    this.receipt = undefined;
    this.modal.close();
    this.dialog.replaceChildren();
    this.modal.restoreFocus();
  }

  private show(mode: WorkspaceDialogMode) {
    this.mode = mode;
    this.receipt = undefined;
    this.render();
  }

  private snapshot() {
    return this.client.snapshot ?? defaultSkillWorkspace();
  }

  private canWrite() {
    return this.client.snapshot && !this.client.busy && !this.client.pending;
  }

  private controls() {
    if (!this.dialog.open) return;
    this.dialog.setAttribute("aria-busy", String(this.client.busy));
    const canWrite = this.canWrite();
    const pinCount = this.snapshot().pins.length;
    for (const element of this.dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button,input")) {
      element.disabled = !availableWhileSaving.has(element.dataset.skillsAction ?? "") && !canWrite;
      if (element.dataset.skillsMove) {
        const destination = Number(element.dataset.skillsMove) + Number(element.dataset.direction);
        element.disabled ||= destination < 0 || destination >= pinCount;
      }
    }
    showWorkspaceNotice(this.dialog.querySelector<HTMLElement>("[data-skills-dialog-notice]")!, this.client, this.t);
  }

  private sync() {
    if (!this.mode || !this.dialog.open) return;
    if (this.snapshot().revision !== this.renderedRevision) this.render();
    else this.controls();
  }

  private render() {
    if (!this.mode) return;
    const previousBody = this.dialog.querySelector<HTMLElement>(".skills-dialog-body");
    const scroll = previousBody?.scrollTop ?? 0;
    const focus = captureRenderFocus(this.dialog);
    const snapshot = this.snapshot();
    setMessageHtml(this.dialog, workspaceDialogView(this.t, this.mode, snapshot, this.options.selected()));
    this.renderedRevision = snapshot.revision;
    this.dialog.querySelector<HTMLElement>(".skills-dialog-body")!.scrollTop = scroll;
    this.controls();
    restoreRenderFocus(this.dialog, focus);
  }

  private input({ target }: Event) {
    if (this.mode?.kind !== "edit" || !(target instanceof HTMLInputElement)) return;
    const locale = target.dataset.skillCategoryLocale;
    if (isSupportedLocale(locale)) this.mode.name[locale] = target.value;
  }

  private change({ target }: Event) {
    if (!this.mode || !(target instanceof HTMLInputElement) || target.disabled) return;
    const { skillsAssignment, skillsPinCategory } = target.dataset;
    if (skillsAssignment) categorize(this.mode, skillsAssignment, target.checked);
    if (skillsPinCategory) this.save(pinCategory(this.snapshot(), skillsPinCategory, target.checked));
  }

  private submit(event: Event) {
    event.preventDefault();
    if (this.mode?.kind !== "edit" || !this.canWrite()) return;
    const operation = saveCategory(this.mode, () => "custom-" + crypto.randomUUID());
    if (operation) this.save(operation);
    else this.dialog.querySelector<HTMLInputElement>('input[name="zh"]')?.focus();
  }

  private click({ target }: MouseEvent) {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>("button") : null;
    if (!this.mode || !button || button.disabled) return;
    const action = dialogAction(button.dataset, this.mode, this.snapshot());
    switch (action?.kind) {
      case "browse":
        this.close();
        this.options.navigate(action.id);
        break;
      case "open-skill":
        this.close();
        this.options.openSkill(action.id);
        break;
      case "edit-category":
        this.show({
          kind: "edit",
          name: { en: "", "zh-CN": "" },
          returnTo: this.mode.kind === "assign" ? this.mode : undefined,
        });
        this.dialog.querySelector<HTMLInputElement>("input")?.focus();
        break;
      case "submit":
        this.dialog.querySelector<HTMLFormElement>("form")?.requestSubmit();
        break;
      case "retry":
        void this.retry();
        break;
      case "command":
        this.save(action);
        break;
      case "page":
      case "close":
        this.apply(action);
        break;
    }
  }

  private save({ command, after }: DialogCommand) {
    const mode = this.mode;
    if (!mode || !this.canWrite()) return;
    const delivery = this.client.change(command);
    const operationId = this.client.pending?.operationId;
    this.receipt = after && operationId ? { mode, operationId, after } : undefined;
    void this.observe(delivery, this.receipt);
  }

  private retry() {
    const receipt = this.receipt;
    const pending = this.client.pending;
    return this.observe(this.client.retry(), receipt?.operationId === pending?.operationId ? receipt : undefined);
  }

  private async observe(delivery: Promise<void>, receipt: DialogReceipt | undefined) {
    try {
      await delivery;
      if (!receipt || this.receipt !== receipt) return;
      this.receipt = undefined;
      if (this.mode === receipt.mode && this.dialog.open) this.apply(receipt.after);
    } catch {
      if (this.receipt === receipt && receipt?.operationId !== this.client.pending?.operationId)
        this.receipt = undefined;
      this.sync();
    }
  }

  private apply(outcome: DialogOutcome) {
    switch (outcome.kind) {
      case "page":
        this.show(outcome.mode);
        break;
      case "close":
        this.close();
        break;
      case "focus-pin": {
        const row = this.dialog.querySelector<HTMLElement>(`[data-skills-pin="${CSS.escape(outcome.pin)}"]`);
        const preferred = row?.querySelector<HTMLElement>(`[data-direction="${outcome.direction}"]:enabled`);
        (preferred ?? row?.querySelector<HTMLElement>("button:enabled"))?.focus({ preventScroll: true });
        break;
      }
    }
  }
}

export function createSkillWorkspaceDialogs(t: Translate, client: SkillWorkspaceClient, options: SkillDialogOptions) {
  return new SkillWorkspaceDialogs(t, client, options);
}
