import { notificationKey, type NotificationItem } from "../../shared/notifications/contracts.js";
import { notificationApi } from "./api.js";
import { NotificationHistory } from "./history.js";

type PreviewRequest = { controller: AbortController; pending?: Promise<void> };
type ReadOverlay = { stamp: number; discounted: boolean };

export class NotificationFeed {
  readonly history: NotificationHistory;
  private readonly reads = new Map<string, ReadOverlay>();
  private previewRequest?: PreviewRequest;
  private items: NotificationItem[] = [];
  private unread = 0;
  private ready = false;
  private failed = false;

  constructor(
    private readonly lifetime: AbortSignal,
    private readonly actions: {
      authorized(): boolean;
      changed(): void;
      pageChanged(): void;
      refresh(): void;
    },
  ) {
    const { authorized, changed, pageChanged } = actions;
    this.history = new NotificationHistory({
      authorized,
      changed,
      pageChanged,
      applyRead: (item) => this.applyRead(item),
    });
  }

  get preview() {
    return { items: this.items, unread: this.unread, ready: this.ready, failed: this.failed };
  }

  refresh() {
    if (this.previewRequest || !this.actions.authorized()) return;
    const request: PreviewRequest = { controller: new AbortController() };
    this.previewRequest = request;
    request.pending = this.readPreview(request);
  }

  suspend() {
    this.cancelPreview();
    this.history.suspend();
  }

  dispose() {
    this.cancelPreview();
    this.history.cancel();
  }

  markRead(entry: NotificationItem) {
    const key = notificationKey(entry);
    if (entry.readAt !== null || this.reads.has(key)) return;
    const read = { stamp: Date.now(), discounted: this.unread > 0 };
    this.reads.set(key, read);
    for (const item of this.copies(key, entry)) item.readAt ??= read.stamp;
    if (read.discounted) this.unread--;
    void this.persistRead(key, read, entry);
  }

  private cancelPreview() {
    const request = this.previewRequest;
    this.previewRequest = undefined;
    request?.controller.abort();
  }

  private async readPreview(request: PreviewRequest) {
    try {
      const { items, unreadCount, partial } = await notificationApi.preview(request.controller.signal);
      if (this.previewRequest !== request || !this.actions.authorized()) return;
      const incomingUnread = new Set(items.filter((item) => item.readAt === null).map(notificationKey));
      this.unread = Math.max(0, unreadCount);
      for (const [key, read] of this.reads) {
        read.discounted = this.unread > 0 && incomingUnread.has(key);
        if (read.discounted) this.unread--;
      }
      this.items = items.map((item) => this.applyRead(item));
      this.failed = Boolean(partial);
    } catch {
      if (this.previewRequest === request && this.actions.authorized()) this.failed = true;
    } finally {
      if (this.previewRequest === request) {
        this.previewRequest = undefined;
        this.ready = true;
        this.actions.changed();
      }
    }
  }

  private applyRead(entry: NotificationItem) {
    const stamp = this.reads.get(notificationKey(entry))?.stamp;
    return stamp !== undefined && entry.readAt === null ? { ...entry, readAt: stamp } : entry;
  }

  private copies(key: string, entry: NotificationItem) {
    return [...this.items, ...this.history.cachedItems(), entry].filter((item) => notificationKey(item) === key);
  }

  private async persistRead(key: string, read: ReadOverlay, entry: NotificationItem) {
    try {
      await notificationApi.read(entry, this.lifetime);
    } catch {
      this.rollbackRead(key, read, entry);
      this.actions.refresh();
      return;
    }
    // Reads dispatched before the write settled can still contain the old unread state.
    await Promise.allSettled([this.previewRequest?.pending, this.history.pending]);
    this.reads.delete(key);
    this.actions.refresh();
  }

  private rollbackRead(key: string, read: ReadOverlay, entry: NotificationItem) {
    this.reads.delete(key);
    if (this.lifetime.aborted) return;
    for (const item of this.copies(key, entry)) if (item.readAt === read.stamp) item.readAt = null;
    if (read.discounted) this.unread++;
    this.actions.changed();
  }
}
