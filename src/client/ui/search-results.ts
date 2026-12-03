import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { renderNoticeBanner } from "./notice-banner.js";
import { AsyncViewState } from "../core/async-view-state.js";

interface SearchControls {
  list: HTMLElement;
  status: HTMLElement;
  more: HTMLButtonElement;
  retry?: HTMLButtonElement;
}

/** Present search progress and scope results to the current view and request; each caller owns query and selection. */
export class SearchResults {
  private readonly reads: AsyncViewState;

  constructor(
    private readonly controls: SearchControls,
    private readonly current: () => boolean,
    private readonly t: Translate,
    lifetime?: AbortSignal,
  ) {
    this.reads = new AsyncViewState(lifetime);
  }

  start(loading: MessageId, hideMore = false) {
    const read = this.reads.start();
    this.loading(loading, hideMore);
    return { signal: read.signal, current: () => this.current() && read.isCurrent() };
  }

  schedule(reload: () => void, delay: number, loading: MessageId, hideMore = true) {
    this.loading(loading, hideMore);
    this.reads.schedule(() => {
      if (this.current()) reload();
    }, delay);
  }

  cancel() {
    this.reads.cancel();
  }

  reset() {
    this.controls.more.hidden = true;
    this.hideRetry();
  }

  private loading(message: MessageId, hideMore: boolean) {
    this.status(message);
    this.controls.list.setAttribute("aria-busy", "true");
    this.controls.more.disabled = true;
    if (hideMore) this.controls.more.hidden = true;
    this.hideRetry();
  }

  page(hasMore: boolean, empty: MessageId | null) {
    this.controls.more.hidden = !hasMore;
    this.status(empty);
  }

  failed(message: MessageId, retry: () => void) {
    this.status(message);
    this.showRetry(retry);
  }

  failedText(message: string, retry: () => void) {
    renderNoticeBanner(this.controls.status, message);
    this.showRetry(retry);
  }

  private hideRetry() {
    const button = this.controls.retry;
    if (!button) return;
    button.hidden = true;
    button.onclick = null;
  }

  private showRetry(retry: () => void) {
    const button = this.controls.retry;
    if (!button) return;
    button.hidden = false;
    button.onclick = () => {
      if (this.current() && !button.hidden) retry();
    };
  }

  status(message: MessageId | null) {
    renderNoticeBanner(this.controls.status, message ? { id: message, t: this.t } : "");
  }

  settled(blocked = false) {
    this.controls.list.setAttribute("aria-busy", "false");
    this.controls.more.disabled = blocked;
  }
}
