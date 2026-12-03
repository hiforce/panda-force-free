import type { KnowledgeGenerationStatus } from "../../shared/knowledge/generation.js";
import { knowledgeRequest } from "./api.js";

/** Only the visible rule panel owns a status read and its next poll. */
export class KnowledgeGenerationProgress {
  private read?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private active = false;

  constructor(
    private readonly project: string,
    private readonly lifetime: AbortSignal,
    private readonly report: (status: KnowledgeGenerationStatus | null) => void,
  ) {
    lifetime.addEventListener("abort", () => this.hide(), { once: true });
  }

  get visible() {
    return this.active && !this.lifetime.aborted;
  }

  open() {
    this.active = true;
  }

  hide() {
    this.active = false;
    this.cancelRead();
  }

  cancelRead() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const read = this.read;
    this.read = undefined;
    read?.abort();
  }

  async refresh() {
    if (!this.visible) return;
    this.cancelRead();
    const read = new AbortController();
    this.read = read;
    try {
      const status = await knowledgeRequest<KnowledgeGenerationStatus>(
        "/generation-status?" + new URLSearchParams({ project: this.project }),
        "GET",
        undefined,
        AbortSignal.any([this.lifetime, read.signal]),
      );
      if (this.read === read && this.visible) this.report(status);
    } catch {
      if (this.read === read && this.visible) this.report(null);
    } finally {
      if (this.read === read && this.visible) {
        this.read = undefined;
        this.timer = setTimeout(() => void this.refresh(), document.visibilityState === "hidden" ? 30000 : 10000);
      }
    }
  }
}
