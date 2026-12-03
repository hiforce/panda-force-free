import { terminalBuildRun, type BuildRun } from "../../shared/builds/run.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { PluginApiError } from "../core/http-errors.js";
import { phaseLabels } from "../i18n/build-phase-labels.js";
import { errorText, setMessageHtml } from "../i18n/index.js";
import { createStaticSitePreview, type StaticSitePreviewApi } from "../ui/static-site-preview.js";

export interface SampleBuildView extends BuildRun {
  theme: { id: string; version: string };
}

export type SampleAction = "start" | "cancel" | "download";

interface SamplePresentation {
  busy: boolean;
  job: SampleBuildView | null;
  pendingId: string;
  error: string;
}

/** Preserves the existing controls, logs and preview DOM while the run changes phase. */
export class BuildSampleProgressView {
  private readonly preview: ReturnType<typeof createStaticSitePreview>;

  constructor(
    private readonly host: HTMLElement,
    private readonly t: Translate,
    api: Pick<StaticSitePreviewApi, "pages" | "preview">,
    private readonly illustration: ((target: HTMLElement) => void) | undefined,
    act: (action: SampleAction) => void,
  ) {
    this.preview = createStaticSitePreview(t, {
      pages: (id) => api.pages(id),
      preview: (id, path) => api.preview(id, path),
      errorPayload: (error) => (error instanceof PluginApiError ? error.payload : null),
    });
    host.classList.add("site-sample-monitor");
    setMessageHtml(
      host,
      `<header><strong>${e(t("plugins.sampleTitle"))}</strong><span role="status" data-sample-status></span></header><p data-sample-identity></p><div class="site-sample-actions"><button type="button" class="wb-button" data-sample-action="start"></button><button type="button" class="wb-button" data-sample-action="cancel">${e(t("builds.cancel"))}</button><button type="button" class="wb-button" data-sample-action="download" hidden>${e(t("builds.download"))}</button></div><p role="status" class="site-sample-error" data-sample-error></p><details data-sample-logs hidden><summary>${e(t("builds.logs"))}</summary><pre data-sample-log-text data-i18n-ignore></pre></details><p data-sample-static hidden>${e(t("builds.previewNotice"))}</p><div class="site-sample-preview" data-sample-preview></div>`,
    );
    this.illustration?.(this.get("[data-sample-preview]"));
    host.onclick = (event) => {
      const button =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-sample-action]") : null;
      if (!button || button.disabled) return;
      const action = button.dataset.sampleAction;
      if (action === "start" || action === "cancel" || action === "download") act(action);
    };
  }

  render({ busy, job, pendingId, error }: SamplePresentation, canStart?: () => boolean) {
    const t = this.t;
    this.host.setAttribute("aria-busy", String(busy));
    const active = job && !terminalBuildRun(job);
    const status = this.get("[data-sample-status]");
    status.textContent = busy ? t("plugins.working") : job ? t(phaseLabels[job.phase]) : t("plugins.sampleReady");
    status.dataset.phase = job?.phase || "idle";
    const start = this.get<HTMLButtonElement>('[data-sample-action="start"]');
    start.textContent = t(
      pendingId ? "plugins.sampleRetryRequest" : job ? "plugins.sampleRebuild" : "plugins.sampleBuild",
    );
    start.disabled = busy || Boolean(active) || canStart?.() === false;
    const cancel = this.get<HTMLButtonElement>('[data-sample-action="cancel"]');
    cancel.hidden = !active;
    cancel.disabled = busy || job?.phase === "cancelling";
    const download = this.get<HTMLButtonElement>('[data-sample-action="download"]');
    download.hidden = !job?.artifactAvailable;
    download.disabled = busy;
    this.get("[data-sample-error]").textContent =
      error || (job?.error ? errorText({ messageId: "builds." + job.error }, t, "builds.unavailable") : "");
    this.get("[data-sample-identity]").textContent = job
      ? `${job.engine} · ${job.theme.id} @ ${job.theme.version}`
      : "";
    this.get("[data-sample-logs]").hidden = !job;
    this.get("[data-sample-static]").hidden = !job?.artifactAvailable;
  }

  logs(text: string) {
    const target = this.get("[data-sample-log-text]");
    if (target.textContent !== text) target.textContent = text;
  }

  showPreview(id: string) {
    return this.preview.mount(this.get("[data-sample-preview]"), id);
  }

  resetPreview() {
    this.preview.clear();
    const host = this.get("[data-sample-preview]");
    host.replaceChildren();
    this.illustration?.(host);
  }

  download(id: string, blob: Blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `site-sample-${id}.zip`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  clear() {
    this.preview.clear();
    this.host.onclick = null;
    this.host.replaceChildren();
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.host.querySelector<T>(selector)!;
  }
}
