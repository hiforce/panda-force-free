import type { Translate } from "../../shared/i18n/messages.js";
import type { SourceLimits } from "../../shared/packages/sources/contracts.js";
import type { SourceStageView } from "../../shared/packages/stages/contracts.js";
import { setMessageHtml, errorText } from "../i18n/index.js";
import type { MountCandidateImports, SourceImportModal } from "../contracts/source-import.js";
import { closestElement, requireElement } from "../core/dom.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { sourceImportApi, SourceApiError, inspectTemplateSource } from "./api.js";
import { renderSourceTask, sourceImportFrame } from "./views.js";
import { createSourceInspection } from "./inspection.js";
import { SourceSubmission } from "./submission.js";
import { SourceTaskList } from "./tasks.js";

type SourceApi = ReturnType<typeof sourceImportApi>;
type RenderSourceNotice = (
  element: HTMLElement,
  message: string,
  options: { error: boolean; hideWhenEmpty?: boolean },
) => void;

/** Each opening owns its inputs, request cancellation, and candidate inspection. */
class SourceImportSession {
  private readonly lifetime = new AbortController();
  private readonly inspectionRead = new AsyncViewState(this.lifetime.signal);
  private readonly inspection;
  private readonly tasks;
  private readonly submission;
  private limits: SourceLimits | null = null;
  private resumeId: string | null = null;
  private autoInspectId: string | null = null;
  private inspectedId: string | null = null;
  private busy = false;
  private policyLoading = false;

  constructor(
    private readonly t: Translate,
    private readonly dialog: HTMLDialogElement,
    private readonly api: SourceApi,
    mountCandidates: MountCandidateImports,
    private readonly renderNotice: RenderSourceNotice,
  ) {
    this.inspection = createSourceInspection(t, this.get("[data-source-inspection]"), mountCandidates);
    this.submission = new SourceSubmission(api);
    const list = this.get("[data-source-tasks]");
    const status = this.get("[data-source-read-status]");
    this.tasks = new SourceTaskList(api, this.lifetime.signal, {
      render: (task, pending) => {
        renderSourceTask(list, task, pending, t);
        this.inspectWhenReady(task);
      },
      empty: (empty) => {
        this.get("[data-source-empty]").hidden = !empty;
      },
      status: (value) => {
        const failed = value?.kind === "failed";
        const text = failed
          ? [this.failureText(value.error), value.paused ? t("sources.autoRefreshPaused") : ""]
              .filter(Boolean)
              .join(" ")
          : value
            ? t("sources.autoRefreshPaused")
            : "";
        this.renderNotice(status, text, { error: failed, hideWhenEmpty: true });
      },
    });
  }

  private get<S extends string>(selector: S) {
    return requireElement(selector, this.dialog);
  }

  private get active() {
    return !this.lifetime.signal.aborted;
  }

  private notice(value: string, error = false) {
    this.renderNotice(this.get("[data-source-notice]"), value, { error });
  }

  private failureText(error: unknown) {
    return errorText(error instanceof SourceApiError ? error.payload : null, this.t, "sources.stageUnavailable");
  }

  private controls() {
    this.get("button[data-source-submit]").disabled = this.busy || !this.limits;
    this.get("form[data-source-form]").setAttribute("aria-busy", String(this.busy));
  }

  close() {
    this.lifetime.abort();
    this.inspection.clear();
  }

  private async loadPolicy() {
    if (this.policyLoading) return;
    this.policyLoading = true;
    try {
      const policy = await this.api.policy(this.lifetime.signal);
      if (!this.active) return;
      this.limits = policy.limits;
      this.controls();
      this.notice("");
    } catch (error) {
      if (this.active) this.notice(this.failureText(error), true);
    } finally {
      this.policyLoading = false;
    }
  }

  async start(selectedFile?: File) {
    void this.tasks.refresh();
    await this.loadPolicy();
    if (this.active && selectedFile) await this.submit(selectedFile);
  }

  private showSourceKind(zip: boolean) {
    this.get("[data-source-zip]").hidden = !zip;
    this.get("[data-source-github]").hidden = zip;
  }

  changeKind() {
    this.resumeId = null;
    this.showSourceKind(this.get("select[data-source-kind]").value === "zip-upload");
  }

  async submit(selectedFile?: File) {
    if (!this.active || this.busy || !this.limits) return;
    this.busy = true;
    this.controls();
    this.notice(this.t("sources.working"));
    try {
      const task =
        this.get("select[data-source-kind]").value === "zip-upload"
          ? await this.submission.upload(selectedFile ?? this.get("input[data-source-file]").files?.[0], {
              signal: this.lifetime.signal,
              limit: this.limits.archiveBytes,
              resumeId: this.resumeId,
              reserved: (receipt) => {
                if (!this.active) return;
                if (selectedFile) this.autoInspectId = receipt.id;
                this.tasks.merge([receipt]);
                this.inspectWhenReady(this.tasks.get(receipt.id));
              },
            })
          : await this.submission.github({
              repository: this.get("input[data-source-repository]").value.trim(),
              ref: this.get("input[data-source-ref]").value.trim() || null,
              root: this.get("input[data-source-root]").value.trim(),
            });
      if (!this.active) return;
      this.tasks.merge([task]);
      this.resumeId = null;
      this.notice("");
    } catch (error) {
      if (this.active) this.notice(this.failureText(error), true);
    } finally {
      if (this.active) {
        this.busy = false;
        this.controls();
        void this.tasks.refresh();
      }
    }
  }

  private inspectWhenReady(task: SourceStageView | undefined) {
    if (!task || this.autoInspectId !== task.id || task.state !== "ready") return;
    this.autoInspectId = null;
    void this.command("inspect", task);
  }

  private async inspect(task: SourceStageView) {
    const { signal, isCurrent } = this.inspectionRead.start();
    this.inspectedId = task.id;
    this.inspection.loading();
    try {
      const result = await inspectTemplateSource(task.id, signal);
      if (isCurrent()) this.inspection.show(result, task.id);
    } catch (error) {
      if (isCurrent()) {
        this.inspection.clear();
        this.notice(this.failureText(error), true);
      }
    }
  }

  private async command(action: "inspect" | "cancel" | "remove", task: SourceStageView) {
    await this.tasks.command(task.id, async () => {
      try {
        if (action === "inspect") return await this.inspect(task);
        const result = action === "cancel" ? await this.api.cancel(task) : await this.api.remove(task);
        if (!this.active) return;
        this.tasks.merge([result]);
        if (action === "remove" && this.inspectedId === task.id) {
          this.inspectedId = null;
          this.inspectionRead.cancel();
          this.inspection.clear();
        }
      } catch (error) {
        if (this.active) this.notice(this.failureText(error), true);
      } finally {
        if (action !== "inspect") void this.tasks.refresh();
      }
    });
  }

  action(action: string | undefined, button: HTMLButtonElement) {
    if (action === "refresh") {
      void this.tasks.refresh();
      if (!this.limits) void this.loadPolicy();
      return;
    }
    const task = this.tasks.get(closestElement("[data-source-task]", button)?.getAttribute("data-source-task") ?? "");
    if (!task) return;
    if (action === "resume") {
      this.resumeId = task.id;
      this.get("select[data-source-kind]").value = "zip-upload";
      this.showSourceKind(true);
      this.notice(this.t("sources.uploadRequired"));
      this.get("input[data-source-file]").click();
    } else if (action === "inspect" || action === "cancel" || action === "remove") void this.command(action, task);
  }
}

export function createSourceImport(
  t: Translate,
  {
    mountCandidates,
    modal,
    renderNotice,
  }: {
    mountCandidates: MountCandidateImports;
    modal: SourceImportModal;
    renderNotice: RenderSourceNotice;
  },
) {
  const dialog = modal.element;
  const api = sourceImportApi("templates");
  let session: SourceImportSession | undefined;
  function close() {
    session?.close();
    session = undefined;
    modal.close();
    modal.restoreFocus({ preventScroll: false });
  }
  modal.interceptCancel(close);
  dialog.onsubmit = (event) => {
    if (!closestElement("[data-source-form]", event.target)) return;
    event.preventDefault();
    void session?.submit();
  };
  dialog.onchange = (event) => {
    if (closestElement("[data-source-kind]", event.target)) session?.changeKind();
  };
  dialog.onclick = (event) => {
    const button = closestElement("button[data-source-action]", event.target);
    if (!(button instanceof HTMLButtonElement) || button.disabled) return;
    if (button.dataset.sourceAction === "close") close();
    else session?.action(button.dataset.sourceAction, button);
  };
  return {
    close,
    open(selectedFile?: File) {
      close();
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMessageHtml(dialog, sourceImportFrame(t));
      modal.show({ returnFocus: opener });
      session = new SourceImportSession(t, dialog, api, mountCandidates, renderNotice);
      return session.start(selectedFile);
    },
  };
}
