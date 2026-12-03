import type { NotificationItem, NotificationPage } from "../../shared/notifications/contracts.js";
import { notificationApi } from "./api.js";

type PageCursor = { cursor: string | null };
type PageRequest = PageCursor & { controller: AbortController; pending?: Promise<void> };

export class NotificationHistory {
  private pages: NotificationPage[] = [];
  private index = 0;
  private request?: PageRequest;
  private retryCursor?: PageCursor;
  private suspendedCursor?: PageCursor;

  constructor(
    private readonly actions: {
      authorized(): boolean;
      applyRead(item: NotificationItem): NotificationItem;
      changed(): void;
      pageChanged(): void;
    },
  ) {}

  get state() {
    const page = this.pages[this.index];
    return {
      items: page?.items ?? [],
      page: this.index + 1,
      hasNext: Boolean(page?.nextCursor),
      loading: Boolean(this.request),
      failed: Boolean(this.retryCursor),
    };
  }

  get pending() {
    return this.request?.pending;
  }

  cachedItems() {
    return this.pages.flatMap(({ items }) => items);
  }

  open() {
    this.cancel();
    this.pages = [];
    this.index = 0;
    this.load(null);
  }

  select(delta: -1 | 1) {
    if (this.request) return;
    const target = this.index + delta;
    const cursor = this.pages[this.index]?.nextCursor;
    if (this.pages[target]) {
      this.index = target;
      this.retryCursor = undefined;
      this.actions.changed();
      this.actions.pageChanged();
    } else if (delta === 1 && cursor) this.load(cursor);
  }

  cancel() {
    const request = this.request;
    this.request = undefined;
    this.suspendedCursor = undefined;
    request?.controller.abort();
  }

  suspend() {
    const interrupted = this.request;
    if (!interrupted) return;
    this.cancel();
    this.suspendedCursor = { cursor: interrupted.cursor };
  }

  resume() {
    const retry = this.suspendedCursor;
    this.suspendedCursor = undefined;
    if (retry) this.load(retry.cursor);
  }

  retry() {
    if (this.retryCursor) this.load(this.retryCursor.cursor);
  }

  private load(cursor: string | null) {
    if (this.request || !this.actions.authorized()) return;
    const request: PageRequest = { cursor, controller: new AbortController() };
    this.request = request;
    this.retryCursor = undefined;
    this.actions.changed();
    request.pending = this.read(request);
  }

  private async read(request: PageRequest) {
    let moved = false;
    try {
      const page = await notificationApi.history(request.cursor, request.controller.signal);
      if (this.request !== request || !this.actions.authorized()) return;
      page.items = page.items.map(this.actions.applyRead);
      if (!page.items.length && this.pages.length) this.pages[this.index]!.nextCursor = null;
      else this.index = this.pages.push(page) - 1;
      moved = true;
    } catch {
      if (this.request === request && this.actions.authorized()) this.retryCursor = { cursor: request.cursor };
    } finally {
      if (this.request === request) {
        this.request = undefined;
        this.actions.changed();
        if (moved) this.actions.pageChanged();
      }
    }
  }
}
