import { onRelease } from "../core/view-life.js";
import { notificationKey, type NotificationItem } from "../../shared/notifications/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { NotificationFeed } from "./feed.js";
import { NotificationCenterView, type NotificationMode } from "./view.js";

export interface NotificationIntentHandler {
  label: MessageId;
  directFromPreview?: boolean;
  run(data: unknown): Promise<void>;
}

const activeIdentity = () =>
  (globalThis as typeof globalThis & { __pandaForceIdentityKey?: string }).__pandaForceIdentityKey;

export class NotificationCenter {
  private readonly view: NotificationCenterView;
  private readonly abort = new AbortController();
  private readonly feed: NotificationFeed;
  private readonly interaction = createLatestRequestGate();
  private mode: NotificationMode = "preview";
  private detail?: NotificationItem;
  private detailOrigin: "preview" | "history" = "history";
  private listScroll = 0;
  private navigating = false;
  private actionFailed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private schedule() {
    clearTimeout(this.timer);
    if (this.abort.signal.aborted || document.hidden || this.navigating) return;
    this.timer = setTimeout(
      () => {
        this.background();
        this.schedule();
      },
      this.view.isOpen ? 15000 : 60000,
    );
  }
  private readonly visibility = () => {
    this.background();
    this.schedule();
  };
  private lastRefresh = 0;
  private readonly background = () => {
    if (Date.now() - this.lastRefresh >= (this.view.isOpen ? 14000 : 59000)) this.update();
  };
  private readonly update = () => {
    if (this.authorized() && !this.navigating && !document.hidden) {
      this.lastRefresh = Date.now();
      this.feed.refresh();
    }
  };
  private readonly leaving = () => {
    this.navigating = true;
    this.schedule();
    this.interaction.next();
    this.feed.suspend();
  };
  private readonly returned = () => {
    this.navigating = false;
    this.schedule();
    if (this.mode === "history" && this.view.isOpen) this.feed.history.resume();
    else this.feed.history.cancel();
    this.update();
  };

  constructor(
    t: Translate,
    private readonly identity: string,
    private readonly actions: {
      intents: Record<string, NotificationIntentHandler>;
      close(): void;
    },
  ) {
    this.feed = new NotificationFeed(this.abort.signal, {
      authorized: () => this.authorized(),
      changed: () => this.render(),
      pageChanged: () => this.focusPage(),
      refresh: this.update,
    });
    this.view = new NotificationCenterView(t, {
      preview: () => this.openPreview(),
      all: () => this.openHistory(),
      back: () => this.back(),
      page: (delta) => this.feed.history.select(delta),
      closed: () => this.feed.history.cancel(),
      entry: (entry) => this.open(entry),
      deliver: () => {
        if (this.detail) this.runIntent(this.detail);
      },
      retry: () => this.retry(),
    });
    onRelease(() => this.dispose());
    window.addEventListener("focus", this.background);
    window.addEventListener("pagehide", this.leaving);
    window.addEventListener("pageshow", this.returned);
    window.addEventListener("panda-force:notifications-changed", this.update);
    document.addEventListener("visibilitychange", this.visibility);
    this.schedule();
    this.render();
    this.update();
  }

  private authorized() {
    if (this.abort.signal.aborted) return false;
    const active = activeIdentity();
    if (active && active !== this.identity) {
      this.dispose();
      return false;
    }
    return true;
  }
  private intent(entry?: NotificationItem) {
    const action = entry?.action;
    return action?.type === "intent" && Object.hasOwn(this.actions.intents, action.name)
      ? this.actions.intents[action.name]
      : undefined;
  }
  render() {
    if (this.abort.signal.aborted) return;
    const preview = this.feed.preview;
    const history = this.feed.history.state;
    this.view.render({
      mode: this.mode,
      entries: this.mode === "preview" ? preview.items : history.items,
      detail: this.mode === "detail" ? this.detail : undefined,
      intentLabel: this.intent(this.detail)?.label,
      direct: (entry) => Boolean(this.intent(entry)?.directFromPreview),
      unread: preview.unread,
      page: history.page,
      hasNext: history.hasNext,
      loading: this.mode === "preview" ? !preview.ready : this.mode === "history" && history.loading,
      error: this.actionFailed
        ? "notifications.actionFailed"
        : (this.mode === "preview" ? preview.failed : history.failed)
          ? "notifications.loadFailed"
          : undefined,
    });
  }

  private openPreview() {
    if (!this.authorized()) return;
    this.interaction.next();
    this.feed.history.cancel();
    this.mode = "preview";
    this.detail = undefined;
    this.actionFailed = false;
    this.render();
    this.view.show();
    this.schedule();
    this.update();
  }
  private openHistory() {
    this.interaction.next();
    this.mode = "history";
    this.detail = undefined;
    this.actionFailed = false;
    this.feed.history.open();
    this.view.focus();
  }

  private focusPage() {
    this.view.scrollTop = 0;
    this.view.focus();
  }

  private back() {
    if (this.mode === "detail") {
      this.interaction.next();
      const key = this.detail && notificationKey(this.detail);
      this.mode = this.detailOrigin;
      this.detail = undefined;
      this.actionFailed = false;
      this.render();
      this.view.scrollTop = this.listScroll;
      this.view.focus(key);
    } else {
      this.openPreview();
      this.view.focus();
    }
  }
  private retry() {
    if (this.actionFailed && this.detail) this.runIntent(this.detail);
    else if (this.mode === "preview") this.update();
    else this.feed.history.retry();
  }

  private open(entry: NotificationItem) {
    if (!this.authorized()) return;
    this.interaction.next();
    this.feed.history.cancel();
    this.feed.markRead(entry);
    this.detailOrigin = this.mode === "preview" ? "preview" : "history";
    this.listScroll = this.view.scrollTop;
    if (this.mode === "preview" && this.intent(entry)?.directFromPreview) {
      this.runIntent(entry);
      return;
    }
    this.mode = "detail";
    this.detail = entry;
    this.actionFailed = false;
    this.render();
    this.view.focus();
  }
  private runIntent(entry: NotificationItem) {
    if (!this.authorized() || entry.action?.type !== "intent") return;
    const intent = this.intent(entry);
    if (!intent) return;
    const interaction = this.interaction.next();
    this.actionFailed = false;
    this.render();
    this.view.closeDialog();
    void intent.run(entry.action.data).catch(() => {
      if (!this.interaction.isCurrent(interaction) || !this.authorized()) return;
      this.mode = "detail";
      this.detail = entry;
      this.actionFailed = true;
      this.render();
      this.view.show();
    });
  }
  private dispose() {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    this.feed.dispose();
    clearTimeout(this.timer);
    window.removeEventListener("focus", this.background);
    window.removeEventListener("pagehide", this.leaving);
    window.removeEventListener("pageshow", this.returned);
    window.removeEventListener("panda-force:notifications-changed", this.update);
    document.removeEventListener("visibilitychange", this.visibility);
    this.view.dispose();
    this.actions.close();
  }
}
