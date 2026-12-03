import type { BotChatMessage, BotChatRead, BotChatSnapshot } from "../../shared/bots/workspace.js";

type FetchChat = <T>(query: string) => Promise<T>;

interface LoadedConversation {
  generation: number;
  cleanup: BotChatSnapshot["cleanup"];
  busy: boolean;
  cursor: string;
  oldest: number;
  hasMore: boolean;
}

function emptyConversation(generation: number): LoadedConversation {
  return { generation, cleanup: "ready", busy: false, cursor: "", oldest: 0, hasMore: false };
}

/** Owns the cached conversation and rejects reads from an earlier conversation generation. */
export class BotChatHistory {
  private snapshot = emptyConversation(0);
  private alive = true;
  private epoch = 0;
  private lastRead = 0;
  private loading: { epoch: number; promise: Promise<void> } | null = null;
  private readonly messages = new Map<string, BotChatMessage>();

  constructor(private readonly request: FetchChat) {}

  get current(): Readonly<LoadedConversation> {
    return this.snapshot;
  }

  get records(): ReadonlyMap<string, BotChatMessage> {
    return this.messages;
  }

  get active() {
    return this.alive;
  }

  capture() {
    const epoch = this.epoch;
    return () => this.alive && this.epoch === epoch;
  }

  reset(generation: number) {
    this.epoch++;
    this.messages.clear();
    this.snapshot = { ...emptyConversation(generation), cleanup: this.snapshot.cleanup };
  }

  close() {
    this.alive = false;
    this.epoch++;
  }

  replyPending() {
    this.snapshot.busy = true;
  }

  merge(snapshot: BotChatSnapshot, older: boolean) {
    if (!this.alive || snapshot.generation < this.snapshot.generation) return null;
    const generationChanged = snapshot.generation !== this.snapshot.generation;
    if (generationChanged) this.reset(snapshot.generation);
    const replaced = !older && Boolean(snapshot.replace);
    if (replaced) {
      this.messages.clear();
      this.snapshot.oldest = 0;
    }
    if (!older) {
      this.snapshot.busy = snapshot.busy;
      this.snapshot.cleanup = snapshot.cleanup;
      this.snapshot.cursor = snapshot.cursor ?? "";
    }
    if (older || !this.snapshot.oldest) this.snapshot.hasMore = snapshot.hasMore;
    for (const message of snapshot.messages) this.messages.set(message.id, message);
    this.snapshot.oldest = this.messages.size
      ? Math.min(...[...this.messages.values()].map((message) => message.sequence))
      : 0;
    return { generationChanged, replaced };
  }

  reload(passive: boolean, accept: (snapshot: BotChatSnapshot) => void): Promise<void> {
    const { busy, cleanup, cursor } = this.snapshot;
    if (!this.alive || (passive && !busy && cleanup === "ready" && Date.now() - this.lastRead < 10000))
      return Promise.resolve();
    if (this.loading?.epoch === this.epoch) return this.loading.promise;
    const current = this.capture();
    const promise = this.request<BotChatRead>(cursor ? "?since=" + encodeURIComponent(cursor) : "")
      .then((snapshot) => {
        if (!current()) return;
        this.lastRead = Date.now();
        if (!("unchanged" in snapshot)) accept(snapshot);
      })
      .finally(() => {
        if (this.loading?.promise === promise) this.loading = null;
      });
    this.loading = { epoch: this.epoch, promise };
    return promise;
  }

  async earlier(accept: (snapshot: BotChatSnapshot) => void) {
    const current = this.capture();
    const snapshot = await this.request<BotChatSnapshot>("?before=" + this.snapshot.oldest);
    if (current() && snapshot.generation === this.snapshot.generation) accept(snapshot);
  }

  async transcript(botName: string, userLabel: () => string) {
    const expected = this.snapshot.generation;
    const current = this.capture();
    const all = new Map<string, BotChatMessage>();
    let before: number | undefined;
    let size = 0;
    while (true) {
      const snapshot = await this.request<BotChatSnapshot>(before ? "?before=" + before : "");
      if (!current() || snapshot.generation !== expected) throw new Error("staleConversation");
      for (const message of snapshot.messages) {
        if (!all.has(message.id)) size += message.text.length;
        all.set(message.id, message);
      }
      if (size > 8 * 1024 * 1024) throw new Error("copyTooLarge");
      if (!snapshot.hasMore) break;
      const next = Math.min(...snapshot.messages.map((message) => message.sequence));
      if (!Number.isSafeInteger(next) || next < 1 || (before !== undefined && next >= before))
        throw new Error("unavailable");
      before = next;
    }
    return [...all.values()]
      .sort((a, b) => a.sequence - b.sequence)
      .filter((message) => message.text)
      .map((message) => `## ${message.role === "user" ? userLabel() : botName}\n\n${message.text}`)
      .join("\n\n");
  }
}
