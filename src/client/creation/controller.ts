import { LazyCreativeAssetsPanel } from "../creative/assets-lazy.js";
import { createRuntimeModelField } from "../runtime-models/model-field.js";
import type { CreationAvailability, CreationTaskView, CreationArtifact } from "../../shared/creation/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { setMessageHtml, errorText } from "../i18n/index.js";

import { creationApiFor, CreationApiError } from "./api.js";
import { CreationDrafts } from "../creation-drafts/store.js";
import { CreationSubmission, creationPanelDraft, creationPanelRequest } from "./submission.js";
import { CreationSkills } from "./skills.js";
import { CreationPanelTasks } from "./panel-tasks.js";
import { creationFrame, creationLoadingFrame, type CreationLocation } from "./views.js";
import { defaultCreationOutput } from "../../shared/creation/default-output.js";
import { ModalDialog } from "../ui/modal-dialog.js";

export interface CreationContext {
  projectId: string;
  treeVersion(): number;
  locations: CreationLocation[];
  parentId: string | null;
  open(documentId: string): Promise<void>;
  openArtifact?(artifact: Exclude<CreationArtifact, { kind: "document" }>): Promise<void>;
  manual(parentId: string | null): Promise<void>;
  history?: boolean;
  prompt?: string;
  draft?: CreationDrafts;
  submitOnOpen?: boolean;
  closed?(): void;
}
function creationDraft(context: CreationContext, identity: string) {
  return context.draft ?? new CreationDrafts(identity, context.projectId);
}

/** Owns one project panel and its fetch generation. Draft identity, skill fields and task cards have separate owners. */
export class DocumentCreationPanel {
  private modelFields?: ReturnType<typeof createRuntimeModelField>;
  private tasks?: CreationPanelTasks;
  private skills: CreationSkills | null = null;
  private active?: { afterClose?: () => void; lifetime: AbortController };
  private readonly assets: LazyCreativeAssetsPanel;
  private readonly modal: ModalDialog;
  constructor(
    private readonly t: Translate,
    private readonly identity: string,
    dialog: HTMLDialogElement = document.createElement("dialog"),
  ) {
    this.modal = new ModalDialog(dialog);
    dialog.id = document.getElementById("projectDocumentCreation")
      ? "projectDocumentCreation-" + crypto.randomUUID()
      : "projectDocumentCreation";
    this.assets = new LazyCreativeAssetsPanel(t, dialog.id + "Assets", identity);
    dialog.className = "creation-dialog";
    document.body.append(dialog);
    this.modal.interceptCancel(() => this.close());
    dialog.addEventListener("close", () => {
      if (!dialog.open) this.tasks?.close();
    });
    dialog.addEventListener("click", (event) => {
      if ((event.target as Element).closest("[data-creation-close]")) this.close();
    });
  }
  close() {
    const current = this.active;
    this.active = undefined;
    current?.lifetime.abort();
    this.tasks?.close();
    this.tasks = undefined;
    this.assets.close();
    this.modelFields?.close();
    this.modelFields = undefined;
    this.skills?.close();
    this.skills = null;
    this.modal.close();
    this.modal.element.replaceChildren();
    current?.afterClose?.();
  }
  async open(context: CreationContext) {
    this.close();
    const active = { afterClose: context.closed, lifetime: new AbortController() };
    this.active = active;
    const creationApi = creationApiFor(context.projectId);
    const current = () => this.active === active && this.modal.element.open;
    setMessageHtml(this.modal.element, creationLoadingFrame(this.t));
    this.modal.show();
    let options: CreationAvailability;
    try {
      options = await creationApi.options(active.lifetime.signal);
    } catch {
      options = { state: "unavailable", profiles: [], defaultProfileId: null, defaultWorkflow: null, capabilities: [] };
    }
    if (!current()) return;
    const store = creationDraft(context, this.identity),
      saved = store.load(),
      submission = new CreationSubmission(
        creationPanelDraft(saved, context.projectId, options.defaultProfileId, context.parentId),
        store,
        creationApi,
      ),
      get = <T extends HTMLElement>(selector: string) => this.modal.element.querySelector<T>(selector)!;
    const modelFields = createRuntimeModelField(this.t, "creation", () => remember());
    this.modelFields = modelFields;
    setMessageHtml(
      this.modal.element,
      creationFrame(this.t, options, context.locations, context.projectId === "personal", modelFields.html()),
    );
    const form = get<HTMLFormElement>("form.creation-compose"),
      prompt = get<HTMLTextAreaElement>('[name="prompt"]'),
      profile = get<HTMLSelectElement>('[name="profileId"]'),
      parent = get<HTMLSelectElement>('[name="parentId"]'),
      submit = get<HTMLButtonElement>("[data-creation-submit]");
    if (context.prompt !== undefined && !submission.state.pending) submission.state.prompt = context.prompt;
    if (!submission.state.profileId) submission.state.profileId = options.defaultProfileId || "";
    prompt.value = submission.state.prompt;
    profile.value = submission.state.profileId;
    parent.value = submission.state.parentId ?? "";
    let busy = false;
    const direct = context.submitOnOpen === true;
    form.hidden = direct;
    if (direct) {
      get(".creation-heading h2").textContent = this.t("projects.draftProgress");
      get(".creation-heading p").textContent = this.t("projects.draftProgressHint");
      get(".creation-history h3").textContent = this.t("projects.currentDraft");
    }
    const notice = (text: string, failed = false) => {
        if (!current()) return;
        const node = get("[data-creation-notice]");
        node.hidden = !text;
        node.textContent = text;
        node.dataset.error = String(failed);
      },
      report = (error: unknown) =>
        notice(
          errorText(error instanceof CreationApiError ? error.payload : null, this.t, "creation.taskActionFailed"),
          true,
        ),
      controls = () => {
        if (!current()) return;
        const pending = !!submission.state.pending;
        for (const field of [prompt, profile, parent]) field.disabled = busy || pending;
        this.skills?.setLocked(busy || pending);
        modelFields.setLocked(busy || pending);
        submit.disabled = busy || (!pending && options.state !== "ready");
        submit.textContent = this.t(
          busy ? "creation.creating" : pending ? "creation.retrySubmission" : "creation.create",
        );
      },
      remember = () => {
        if (current() && !busy)
          submission.remember({
            prompt: prompt.value,
            profileId: profile.value,
            ...modelFields.read(),
            parentId: parent.value || null,
            selections: this.skills?.read() ?? [],
          });
      };
    const tasks = new CreationPanelTasks(this.modal.element, this.t, {
      api: creationApi,
      project: context.projectId,
      direct,
      revealHistory: context.history === true,
      current,
      report,
      open: (artifact) => {
        this.close();
        if (artifact.kind === "document") void context.open(artifact.documentId).catch(report);
        else if (context.openArtifact) void context.openArtifact(artifact).catch(report);
        else
          void this.assets.follow(artifact.projectId, artifact.assetId, async () => {}, artifact.version).catch(report);
      },
    });
    this.tasks = tasks;
    this.skills = new CreationSkills(
      get("[data-creation-skills]"),
      this.t,
      submission.state.selections,
      options.capabilities,
      () => {
        remember();
        controls();
      },
      report,
    );
    form.oninput = remember;
    form.onchange = remember;
    get<HTMLButtonElement>("[data-creation-manual]").onclick = () => {
      const target = parent.value || null;
      this.close();
      void context.manual(target);
    };
    const accept = (task: CreationTaskView) => {
      if (!submission.state.profileId) submission.state.profileId = options.defaultProfileId || "";
      prompt.value = submission.state.prompt;
      this.skills?.setSelected(submission.state.selections, true);
      tasks.accept(task);
    };
    const send = async () => {
      if (!current() || busy || submit.disabled) return;
      if (!submission.state.pending) {
        await modelReady;
        if (!current() || busy) return;
        if (!modelFields.ready()) {
          form.hidden = false;
          report(new Error(this.t("harness.selectionError")));
          return;
        }
      }
      if (!submission.state.pending) {
        if (!form.checkValidity()) {
          form.hidden = false;
          const invalid = form.querySelector<HTMLElement>(":invalid");
          const details = invalid?.closest("details");
          if (details) details.open = true;
          form.reportValidity();
          return;
        }
        remember();
      }
      busy = true;
      controls();
      tasks.invalidate();
      try {
        const task = await submission.send(() =>
          creationPanelRequest(submission.state, {
            projectId: context.projectId,
            treeVersion: context.treeVersion(),
            locale: document.documentElement.lang || "en",
            outputType: defaultCreationOutput(options),
          }),
        );
        if (!current()) return;
        accept(task);
        notice(this.t("creation.submitted"));
        tasks.scrollTo(task.id);
      } catch (error) {
        if (current()) {
          form.hidden = false;
          notice(
            submission.state.pending
              ? this.t("creation.deliveryUncertain")
              : errorText(
                  error instanceof CreationApiError ? error.payload : null,
                  this.t,
                  "creation.taskActionFailed",
                ),
            true,
          );
        }
      } finally {
        busy = false;
        controls();
      }
    };
    const modelReady = modelFields.mount(form, {
      runtimeId: submission.state.runtimeId,
      model: submission.state.model,
      effort: submission.state.effort,
    });
    form.onsubmit = (event) => {
      event.preventDefault();
      void send();
    };
    controls();
    if (options.state !== "ready") {
      form.hidden = false;
      notice(this.t("creation.unavailable"));
    } else if (saved?.prompt && context.prompt === undefined) notice(this.t("creation.briefRecovered"));
    if (!direct) tasks.start();
    if (submission.state.pending) {
      const accepted = await submission.confirm();
      if (current() && accepted) {
        accept(accepted);
        controls();
      } else if (current() && direct) await send();
    } else if (direct && options.state === "ready") await send();
    else prompt.focus({ preventScroll: true });
  }
}
