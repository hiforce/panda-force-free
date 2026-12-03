import type { Translate } from "../../shared/i18n/messages.js";
import type { KnowledgeGenerationPolicy, KnowledgeGenerationStatus } from "../../shared/knowledge/generation.js";
import { defaultGenerationPolicy, generationChange } from "../../shared/knowledge/generation.js";
import { isRecord } from "../../shared/records.js";
import { stableJson } from "../../shared/stable-json.js";
import { knowledgeRequest, knowledgeApi, KnowledgeApiError } from "./api.js";
import { KnowledgeGenerationForm } from "./generation-form.js";
import { KnowledgeGenerationProgress } from "./generation-progress.js";

interface ScopePreview {
  count: number;
  commit: string;
}

function validPreview(value: unknown): value is ScopePreview {
  return (
    isRecord(value) &&
    typeof value.count === "number" &&
    Number.isSafeInteger(value.count) &&
    value.count >= 0 &&
    typeof value.commit === "string" &&
    /^(?:[a-f0-9]{40}|empty)$/.test(value.commit)
  );
}

function readPolicy(value: unknown): KnowledgeGenerationPolicy {
  if (!isRecord(value)) throw new KnowledgeApiError("unavailable");
  const { backfill: _backfill, ...policy } = generationChange({ ...value, backfill: false });
  return policy;
}

/** Rule mutations own their draft and preview credential apart from background progress reads. */
export class KnowledgeGenerationView {
  private policy = defaultGenerationPolicy();
  private form?: KnowledgeGenerationForm;
  private busy = false;
  private loaded = false;
  private uncertain = false;
  private available = false;
  private policyRead?: AbortController;
  private reloadOnOpen = false;
  private previewRead?: AbortController;
  private approval?: { commit: string; input: string };
  private readonly progress: KnowledgeGenerationProgress;

  constructor(
    private readonly host: HTMLElement,
    private readonly project: string,
    private readonly t: Translate,
    private readonly signal: AbortSignal,
    private readonly changed: () => void,
  ) {
    this.progress = new KnowledgeGenerationProgress(project, signal, (status) => this.updateStatus(status));
  }

  async open() {
    if (this.signal.aborted) return;
    this.progress.open();
    this.form ??= new KnowledgeGenerationForm(this.host, this.project, this.t, this.signal, {
      changed: () => this.clearPreview(),
      preview: () => void this.preview(),
      reload: () => void this.load(),
      refresh: () => {
        if (!this.busy) void this.progress.refresh();
      },
      save: () => void this.save(),
    });
    if (!this.loaded || this.reloadOnOpen) await this.load();
    else if (!this.busy) void this.progress.refresh();
  }

  hide() {
    this.progress.hide();
    if (this.previewRead) this.clearPreview();
    const read = this.policyRead;
    if (read) {
      this.policyRead = undefined;
      this.reloadOnOpen = true;
      read.abort();
      this.busy = false;
      this.controls();
    }
  }

  private get canApply() {
    return Boolean(
      this.form &&
      this.loaded &&
      !this.busy &&
      !this.uncertain &&
      (!this.form.enabled || (this.available && this.approval)),
    );
  }

  private controls() {
    this.form?.controls({
      busy: this.busy,
      loaded: this.loaded,
      apply: this.canApply,
      preview: !this.busy && this.loaded && !this.uncertain,
    });
  }

  private clearPreview() {
    const previous = this.previewRead;
    this.previewRead = undefined;
    this.approval = undefined;
    previous?.abort();
    this.form?.preview("knowledge.rulesPreviewHint");
    this.controls();
  }

  private beginMutation() {
    this.busy = true;
    this.progress.cancelRead();
    this.clearPreview();
  }

  private finishMutation() {
    if (this.signal.aborted) return;
    this.busy = false;
    this.controls();
    void this.progress.refresh();
  }

  private adopt(policy: KnowledgeGenerationPolicy) {
    this.policy = policy;
    this.uncertain = false;
    this.loaded = true;
    this.form?.fill(policy);
  }

  private input(form: KnowledgeGenerationForm) {
    try {
      return form.read(this.policy);
    } catch {
      form.notice("knowledge.invalidInput");
      return null;
    }
  }

  private async load() {
    const form = this.form;
    if (!form || this.busy || !this.progress.visible) return;
    const read = new AbortController();
    const signal = AbortSignal.any([this.signal, read.signal]);
    this.policyRead = read;
    this.reloadOnOpen = false;
    this.beginMutation();
    form.notice("knowledge.loading");
    try {
      const [result, options] = await Promise.all([
        knowledgeRequest<{ policy: unknown }>(
          "/generation-policy?" + new URLSearchParams({ project: this.project }),
          "GET",
          undefined,
          signal,
        ),
        knowledgeApi.options(signal),
      ]);
      if (this.policyRead !== read || signal.aborted) return;
      const policy = readPolicy(result.policy);
      if (this.loaded && policy.revision < this.policy.revision) {
        this.requireReload();
        return;
      }
      this.available = options.available;
      form.availability(this.available);
      this.adopt(policy);
      form.notice();
      void form.reloadSources();
    } catch (error) {
      if (this.policyRead === read && !signal.aborted) this.report(error);
    } finally {
      if (this.policyRead === read) {
        this.policyRead = undefined;
        read.abort();
        this.finishMutation();
      }
    }
  }

  private report(error: unknown) {
    this.form?.notice(
      this.uncertain || (error instanceof KnowledgeApiError && error.code === "conflict")
        ? "knowledge.rulesSaveUnknown"
        : error instanceof KnowledgeApiError && error.code === "budget"
          ? "knowledge.rulesBudget"
          : "knowledge.unavailable",
    );
  }

  private async preview() {
    const form = this.form;
    if (!form || this.busy || !this.loaded || this.uncertain || !this.progress.visible || !form.valid()) return;
    const input = this.input(form);
    if (!input) return;
    this.clearPreview();
    const read = new AbortController();
    this.previewRead = read;
    form.preview("knowledge.loading");
    try {
      const result = await knowledgeRequest<unknown>(
        "/generation-preview",
        "POST",
        { project: this.project, policy: input },
        AbortSignal.any([this.signal, read.signal]),
      );
      if (this.previewRead !== read || !this.progress.visible) return;
      if (!validPreview(result)) throw new KnowledgeApiError("unavailable");
      this.approval = { commit: result.commit, input: stableJson(input) };
      form.preview("knowledge.rulesPreviewResult", result.count);
      form.notice();
    } catch (error) {
      if (this.previewRead !== read || !this.progress.visible) return;
      form.preview("knowledge.rulesPreviewHint");
      this.report(error);
    } finally {
      if (this.previewRead === read && this.progress.visible) {
        this.previewRead = undefined;
        this.controls();
      }
    }
  }

  private async save() {
    const form = this.form;
    if (!form || !this.canApply || !this.progress.visible) return;
    const input = this.input(form);
    if (!input) return;
    const approval = this.approval;
    const sourceCommit =
      input.enabled && approval && approval.input === stableJson(input) ? approval.commit : undefined;
    if (input.enabled && sourceCommit === undefined) {
      this.clearPreview();
      return;
    }
    this.beginMutation();
    try {
      const result = await knowledgeRequest<{ policy: unknown }>(
        "/generation-policy",
        "PUT",
        { project: this.project, policy: input, ...(sourceCommit !== undefined ? { sourceCommit } : {}) },
        this.signal,
      );
      if (this.signal.aborted) return;
      const policy = readPolicy(result.policy);
      if (policy.revision !== input.revision + 1) {
        this.requireReload();
        return;
      }
      this.adopt(policy);
      form.notice("knowledge.rulesSaved");
      this.changed();
    } catch {
      if (!this.signal.aborted) this.requireReload();
    } finally {
      this.finishMutation();
    }
  }

  private updateStatus(status: KnowledgeGenerationStatus | null) {
    if (this.busy || (status && this.loaded && status.policyRevision < this.policy.revision)) return;
    this.form?.status(status);
    if (status && this.loaded && status.policyRevision > this.policy.revision) this.requireReload();
  }

  private requireReload() {
    this.uncertain = true;
    this.clearPreview();
    this.form?.notice("knowledge.rulesSaveUnknown");
  }
}
