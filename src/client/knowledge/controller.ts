import type { Translate } from "../../shared/i18n/messages.js";
import type { KnowledgeTask } from "../../shared/knowledge/tasks.js";
import { localizeAttribute, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { knowledgeApi, knowledgeRequest, KnowledgeApiError } from "./api.js";
import { knowledgeFrame, type KnowledgePanelContext } from "./views.js";
import { KnowledgeTaskList } from "./task-list.js";
import { KnowledgeReviewPreference } from "./preference.js";
import { KnowledgeSubmission } from "./submission.js";
import { KnowledgeGenerationView } from "./generation.js";
import { KnowledgeSourcePicker } from "./source-picker.js";

/** The panel owns a view lifetime; tasks continue in their dedicated channel when it is closed. */
export class KnowledgePanel {
  private readonly modal = new ModalDialog("workbench-dialog knowledge-panel", {
    id: "knowledgePanel-" + crypto.randomUUID(),
  });
  private lifetime: AbortController | null = null;
  constructor(
    private readonly t: Translate,
    private readonly identity: string,
  ) {
    const dialog = this.modal.element;
    localizeAttribute(dialog, "aria-label", "knowledge.title", undefined, t);
    this.modal.interceptCancel(() => this.close());
    dialog.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("[data-knowledge-close],a[data-wb=route]"))
        this.close();
    });
  }
  close() {
    this.lifetime?.abort();
    this.lifetime = null;
    this.modal.close();
    this.modal.element.replaceChildren();
    this.modal.restoreFocus();
  }
  async open(context: KnowledgePanelContext) {
    this.close();
    const dialog = this.modal.element;
    const lifetime = new AbortController(),
      { signal } = lifetime;
    this.lifetime = lifetime;
    setMessageHtml(dialog, knowledgeFrame(this.t));
    this.modal.show();
    const get = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!,
      notice = (text: string) => {
        if (!signal.aborted) get("[data-knowledge-notice]").textContent = text;
      },
      report = (error: unknown) =>
        notice(
          this.t(
            error instanceof KnowledgeApiError && error.code === "contextLimit"
              ? "knowledge.contextLimit"
              : error instanceof KnowledgeApiError && error.code === "budget"
                ? "knowledge.rulesBudget"
                : error instanceof KnowledgeApiError && error.code === "conflict"
                  ? "knowledge.conflict"
                  : error instanceof KnowledgeApiError && error.code === "invalidInput"
                    ? "knowledge.invalidInput"
                    : "knowledge.unavailable",
          ),
        ),
      submission = new KnowledgeSubmission(this.identity, context.project),
      form = get<HTMLFormElement>("[data-knowledge-compose]"),
      purpose = form.elements.namedItem("pf-knowledge-purpose") as HTMLTextAreaElement,
      submit = get<HTMLButtonElement>("[data-knowledge-submit]");
    if (submission.pending) purpose.value = submission.pending.purpose;
    let available = false;
    let busy = false;
    const controls = () => {
      const pending = !!submission.pending;
      purpose.disabled = !available || busy || pending;
      sourcePicker.setDisabled(!available || busy || pending);
      submit.disabled = !available || busy || (!pending && (!sourcePicker.ready || !sourcePicker.selection.ids.length));
      submit.textContent = this.t(pending ? "knowledge.retrySubmission" : "knowledge.start");
    };
    const sourcePicker = new KnowledgeSourcePicker(dialog, context, this.t, signal, submission.pending, controls);
    const preference = new KnowledgeReviewPreference(
      dialog,
      context.project,
      this.t,
      signal,
      () => {
        notice(this.t("knowledge.policySaved"));
        void taskList.refresh();
      },
      report,
    );
    const taskList = new KnowledgeTaskList(dialog, context.project, this.t, signal, {
      notice,
      report,
      automaticReview: () => preference.automatic,
    });
    const generation = new KnowledgeGenerationView(
      get("[data-knowledge-rule-view]"),
      context.project,
      this.t,
      signal,
      () => void taskList.refresh(),
    );
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-knowledge-section]")) {
      button.onclick = () => {
        const rules = button.dataset.knowledgeSection === "rules";
        get("[data-knowledge-task-view]").hidden = rules;
        get("[data-knowledge-rule-view]").hidden = !rules;
        for (const other of dialog.querySelectorAll<HTMLButtonElement>("[data-knowledge-section]"))
          other.setAttribute("aria-pressed", String(other === button));
        if (rules) void generation.open().catch(report);
        else generation.hide();
        get(".knowledge-scroll").scrollTop = 0;
      };
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      if (busy || !available) return;
      const selected = sourcePicker.selection;
      if (!submission.pending && !sourcePicker.ready) return;
      if (!submission.pending && (!selected.ids.length || selected.ids.length > 32))
        return notice(this.t("knowledge.selectionLimit"));
      const input = submission.begin(selected.ids, purpose.value, selected.contentKinds);
      busy = true;
      controls();
      void knowledgeRequest<{ task: KnowledgeTask }>("/tasks", "POST", input, signal)
        .then(({ task }) => {
          submission.acknowledge();
          if (signal.aborted) return;
          taskList.accepted(task);
          notice("");
        })
        .catch((error) => {
          if (!signal.aborted) report(error);
        })
        .finally(() => {
          if (!signal.aborted) {
            busy = false;
            controls();
          }
        });
    };
    notice(this.t(submission.pending ? "knowledge.pending" : "knowledge.loading"));
    try {
      const [options] = await Promise.all([
        knowledgeApi.options(signal),
        preference.load(),
        taskList.refresh(),
        sourcePicker.load(),
      ]);
      if (signal.aborted) return;
      available = options.available;
      controls();
      if (!submission.pending) notice(available ? "" : this.t("knowledge.unavailable"));
      taskList.schedule();
    } catch (error) {
      if (!signal.aborted) report(error);
    }
  }
}
