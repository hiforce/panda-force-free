import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import {
  generationChange,
  type KnowledgeGenerationPolicy,
  type KnowledgeGenerationStatus,
} from "../../shared/knowledge/generation.js";
import { localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { KnowledgeGenerationOriginalSources } from "./generation-originals.js";
import { KnowledgeGenerationSources } from "./generation-sources.js";
import { knowledgeGenerationHtml, knowledgeRuleStatusHtml } from "./generation-view.js";

export class KnowledgeGenerationForm {
  private readonly sources: KnowledgeGenerationSources;
  private readonly originals: KnowledgeGenerationOriginalSources;
  private readonly form: HTMLFormElement;

  constructor(
    private readonly host: HTMLElement,
    project: string,
    private readonly t: Translate,
    signal: AbortSignal,
    actions: { changed(): void; preview(): void; reload(): void; refresh(): void; save(): void },
  ) {
    setMessageHtml(host, knowledgeGenerationHtml(t));
    this.sources = new KnowledgeGenerationSources(host, project, t, signal, actions.changed);
    this.originals = new KnowledgeGenerationOriginalSources(host, project, t, signal, actions.changed);
    this.form = this.get<HTMLFormElement>("[data-rule-form]");
    this.form.oninput = actions.changed;
    this.get<HTMLButtonElement>("[data-rule-preview]").onclick = actions.preview;
    this.get<HTMLButtonElement>("[data-rule-reload]").onclick = actions.reload;
    this.get<HTMLButtonElement>("[data-rule-status-refresh]").onclick = actions.refresh;
    this.form.onsubmit = (event) => {
      event.preventDefault();
      actions.save();
    };
  }

  get enabled() {
    return this.field("enabled").checked;
  }

  valid() {
    return this.form.reportValidity();
  }

  read(policy: KnowledgeGenerationPolicy) {
    const originals = this.originals.value();
    return generationChange({
      ...policy,
      enabled: this.enabled,
      purpose: this.field<HTMLTextAreaElement>("purpose").value,
      selection: {
        ...this.sources.value(this.field("all").checked),
        ...(originals ? { originals } : {}),
      },
      dailyLimit: this.field("daily").valueAsNumber,
      pendingLimit: this.field("pending").valueAsNumber,
      backfill: this.field("backfill").checked,
    });
  }

  fill(policy: KnowledgeGenerationPolicy) {
    this.field("enabled").checked = policy.enabled;
    this.field<HTMLTextAreaElement>("purpose").value = policy.purpose;
    this.field("all").checked = policy.selection.all;
    this.field("daily").value = String(policy.dailyLimit);
    this.field("pending").value = String(policy.pendingLimit);
    this.field("backfill").checked = false;
    this.sources.fill(policy.selection);
    this.originals.fill(policy.selection.originals);
  }

  reloadSources() {
    return this.sources.loaded ? this.sources.load(0, true) : Promise.resolve();
  }

  availability(available: boolean) {
    this.get("[data-rule-availability]").hidden = available;
  }

  controls({ busy, loaded, apply, preview }: { busy: boolean; loaded: boolean; apply: boolean; preview: boolean }) {
    this.get<HTMLFieldSetElement>("[data-rule-fields]").disabled = busy || !loaded;
    this.get<HTMLButtonElement>("[data-rule-apply]").disabled = !apply;
    this.get<HTMLButtonElement>("[data-rule-preview]").disabled = !preview;
    this.get<HTMLButtonElement>("[data-rule-reload]").disabled = busy;
    this.get<HTMLButtonElement>("[data-rule-status-refresh]").disabled = busy;
    this.field<HTMLTextAreaElement>("purpose").required = this.enabled;
  }

  notice(message?: MessageId) {
    const notice = this.get("[data-rule-notice]");
    if (message) localizeText(notice, message, undefined, this.t);
    else setOpaqueText(notice, "");
  }

  preview(message: MessageId, count?: number) {
    localizeText(this.get("[data-rule-preview-notice]"), message, count === undefined ? undefined : { count }, this.t);
  }

  status(status: KnowledgeGenerationStatus | null) {
    const notice = this.get("[data-rule-status-notice]");
    notice.hidden = status !== null;
    if (status) {
      setMessageHtml(this.get("[data-rule-status]"), knowledgeRuleStatusHtml(status, this.t));
    } else {
      localizeText(notice, "knowledge.unavailable", undefined, this.t);
    }
  }

  private get<T extends HTMLElement = HTMLElement>(query: string) {
    return this.host.querySelector<T>(query)!;
  }

  private field<T extends HTMLInputElement | HTMLTextAreaElement = HTMLInputElement>(name: string) {
    return this.get<T>('[name="pf-knowledge-rule-' + name + '"]');
  }
}
