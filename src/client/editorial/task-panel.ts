import { escapeHtml as e } from "../../shared/html.js";
import type { DocumentRecord } from "../../shared/documents/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { createRuntimeModelField } from "../runtime-models/model-field.js";
import type { EditorialApi } from "./api.js";
import { modelControls, taskHistory, taskView } from "./task-views.js";
import { createEditorialTasks } from "./tasks.js";

interface TaskPanelOptions {
  dialog: HTMLDialogElement;
  record: DocumentRecord;
  api: EditorialApi;
  t: Translate;
  isCurrent(): boolean;
  blockedByReview(): boolean;
  changed(): void;
  failed(error: unknown): void;
}

/** One dialog opening owns the model controls. The tasks port owns requests and polling. */
export function createEditorialTaskPanel({
  dialog,
  record,
  api,
  t,
  isCurrent,
  blockedByReview,
  changed,
  failed,
}: TaskPanelOptions) {
  const get = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  let taskMarkup = "";
  let taskHistoryMarkup = "";
  let profilesMarkup = "";
  let runtimeFields: ReturnType<typeof createRuntimeModelField> | undefined;
  const tasks = createEditorialTasks(
    record,
    () => {
      if (!isCurrent()) return;
      render();
      changed();
    },
    failed,
    api,
  );

  function render() {
    const { state } = tasks;
    if (state.ready) {
      const options =
        (state.runtimeSelection ? `<option value="__harness_runtime__">${e(t("harness.title"))}</option>` : "") +
        state.profiles
          .map((profile) => `<option value="${e(profile.id)}">${e(profile.id)} · ${e(profile.model)}</option>`)
          .join("");
      if (options !== profilesMarkup) {
        const select = get<HTMLSelectElement>("#editorialProcessor"),
          selected = select.value;
        setMessageHtml(select, options);
        if (
          (state.runtimeSelection && selected === "__harness_runtime__") ||
          state.profiles.some((profile) => profile.id === selected)
        )
          select.value = selected;
        profilesMarkup = options;
      }
      localizeText(
        get("#editorialProcessorHint"),
        state.runtimeSelection && get<HTMLSelectElement>("#editorialProcessor").value === "__harness_runtime__"
          ? "harness.selectionHint"
          : state.configurationInvalid
            ? "editorial.invalidProcessorConfiguration"
            : state.profiles.length
              ? "editorial.providerScope"
              : "editorial.noProcessors",
        undefined,
        t,
      );
    } else
      localizeText(
        get("#editorialProcessorHint"),
        state.loadError ? "editorial.processorsUnavailable" : "editorial.loadingProcessors",
        undefined,
        t,
      );
    const runtimeHost = get<HTMLElement>("[data-editorial-runtime]");
    if (state.ready && state.runtimeSelection && !runtimeFields) {
      runtimeFields = createRuntimeModelField(t, "editorial", () => {
        if (isCurrent()) updateControls();
      });
      setMessageHtml(runtimeHost, runtimeFields.html());
      runtimeFields.mount(runtimeHost);
    }
    const card = taskView(t, tasks),
      history = taskHistory(t, tasks);
    if (!taskMarkup && state.current && ["queued", "running"].includes(state.current.state))
      get<HTMLDetailsElement>(".editorial-model-controls").open = true;
    if (card !== taskMarkup) {
      setMessageHtml(get("#editorialTask"), card);
      taskMarkup = card;
    }
    if (history !== taskHistoryMarkup) {
      setMessageHtml(get("#editorialTaskHistory"), history);
      taskHistoryMarkup = history;
    }
  }
  function updateControls() {
    const { state } = tasks,
      blocked = blockedByReview() || state.pending;
    get<HTMLButtonElement>('[data-editorial-action="model-submit"]').disabled =
      blocked ||
      !state.ready ||
      (!state.runtimeSelection && !state.profiles.length) ||
      (get<HTMLSelectElement>("#editorialProcessor").value === "__harness_runtime__" && !runtimeFields?.ready()) ||
      (!!state.current && ["queued", "running"].includes(state.current.state));
    for (const id of ["#editorialMode", "#editorialProcessor", "#editorialTaskHistory"])
      get<HTMLSelectElement>(id).disabled =
        blocked ||
        !state.ready ||
        tasks.uncertainSubmission ||
        (id === "#editorialProcessor" && !state.runtimeSelection && !state.profiles.length);
    const runtimeSelected = get<HTMLSelectElement>("#editorialProcessor").value === "__harness_runtime__";
    get<HTMLElement>("[data-editorial-runtime]").hidden = !runtimeSelected;
    runtimeFields?.setLocked(
      blocked || tasks.uncertainSubmission || (!!state.current && ["queued", "running"].includes(state.current.state)),
    );
    for (const action of ["model-cancel", "model-retry", "model-view"]) {
      const button = dialog.querySelector<HTMLButtonElement>(`[data-editorial-action="${action}"]`);
      if (button) button.disabled = blocked || (action === "model-view" && !state.current?.proposalId);
    }
    localizeText(
      get('[data-editorial-action="model-submit"]'),
      tasks.uncertainSubmission ? "editorial.retrySubmission" : "editorial.submitJob",
      undefined,
      t,
    );
  }

  return {
    mount() {
      setMessageHtml(get("#editorialTaskWorkspace"), modelControls(t));
      get<HTMLSelectElement>("#editorialProcessor").addEventListener("change", updateControls);
    },
    updateControls,
    load: tasks.load,
    select: tasks.select,
    proposalId: () => tasks.state.current?.proposalId,
    close() {
      tasks.close();
      runtimeFields?.close();
    },
    run(action: string) {
      switch (action) {
        case "model-submit": {
          const processor = get<HTMLSelectElement>("#editorialProcessor").value;
          return tasks.submit(
            get<HTMLSelectElement>("#editorialMode").value as "proofread" | "rewrite",
            processor,
            processor === "__harness_runtime__" ? runtimeFields?.read() : undefined,
          );
        }
        case "model-reload":
          return tasks.load();
        case "model-cancel":
          return tasks.cancel();
        case "model-retry":
          return tasks.retry();
      }
    },
  };
}
