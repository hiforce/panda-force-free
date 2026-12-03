import { GadgetApiError, type GadgetClient } from "../../gadget/sdk/client.js";
import type { GadgetLayout, GadgetManifest } from "../../shared/gadget/contracts.js";
import { decodeGadgetLayout, defaultGadgetLayout, validateGadgetLayout } from "../../shared/gadget/layout.js";
import { AsyncViewState } from "../core/async-view-state.js";
import type { GadgetMessage } from "./messages.js";

type GadgetCatalogEntry = GadgetManifest & { frontend?: boolean };

export function gadgetErrorCode(error: unknown): GadgetMessage {
  return error instanceof GadgetApiError &&
    ["conflict", "forbidden", "missing", "incompatible", "invalidInput"].includes(error.code)
    ? (error.code as GadgetMessage)
    : "unavailable";
}

/** Holds the editable layout and the exact operation awaiting a definitive receipt. */
export class GadgetLayoutDraft {
  private readonly reads = new AsyncViewState();
  private saved: GadgetLayout;
  private draft: GadgetLayout | null = null;
  private readonly history: GadgetLayout[] = [];
  private operation: { id: string; layout: GadgetLayout } | null = null;
  ready = false;
  error: GadgetMessage | null = null;
  loading = false;
  saving = false;
  dirty = false;

  constructor(
    private readonly api: Pick<GadgetClient, "catalog" | "layout" | "save">,
    public manifests: GadgetCatalogEntry[],
    private readonly view: { changed(): void; adopted(source: "save" | "reload"): void },
  ) {
    this.saved = defaultGadgetLayout(manifests);
  }

  get layout() {
    return this.draft ?? this.saved;
  }
  get editing() {
    return this.draft !== null;
  }
  get pending() {
    return this.operation !== null;
  }
  get canUndo() {
    return this.history.length > 0;
  }

  start() {
    if (!this.ready) return false;
    this.cancelReads();
    this.draft ??= structuredClone(this.saved);
    return true;
  }

  cancelReads() {
    this.reads.cancel();
    this.loading = false;
  }

  load() {
    if (this.pending) return Promise.resolve();
    return this.read(
      (signal) => Promise.all([this.api.catalog(signal), this.api.layout(signal)]),
      ([catalog, layout]) => {
        const snapshot = decodeGadgetLayout(layout);
        if (!snapshot || !Array.isArray(catalog?.gadgets)) throw new GadgetApiError("unavailable", 502);
        this.manifests = catalog.gadgets;
        this.saved = snapshot;
        this.ready = true;
        this.error = null;
      },
    );
  }

  reload() {
    if (this.pending) return Promise.resolve();
    return this.read(
      (signal) => this.api.layout(signal),
      (layout) => this.adopt(layout, "reload"),
    );
  }

  change(edit: (layout: GadgetLayout) => void): "changed" | "invalid" | "ignored" {
    if (!this.draft || this.pending) return "ignored";
    const before = structuredClone(this.draft);
    try {
      edit(this.draft);
      if (JSON.stringify(this.draft) === JSON.stringify(before)) return "ignored";
      validateGadgetLayout(this.draft, this.manifests, this.saved);
    } catch {
      this.draft = before;
      return "invalid";
    }
    this.cancelReads();
    this.history.push(before);
    if (this.history.length > 30) this.history.shift();
    this.dirty = true;
    this.error = null;
    return "changed";
  }

  restore() {
    return this.change((layout) =>
      Object.assign(layout, defaultGadgetLayout(this.manifests), { revision: this.saved.revision }),
    );
  }

  undo() {
    if (!this.canUndo || this.pending) return false;
    this.cancelReads();
    this.draft = this.history.pop()!;
    this.dirty = true;
    return true;
  }

  discard() {
    if (this.pending) return false;
    this.cancelReads();
    this.clearDraft();
    return true;
  }

  async save() {
    if (this.saving || !this.draft) return;
    this.cancelReads();
    const operation = (this.operation ??= { id: crypto.randomUUID(), layout: structuredClone(this.draft) });
    this.saving = true;
    this.error = null;
    this.view.changed();
    try {
      const result = await this.api.save(operation.layout, operation.id);
      this.adopt(result, "save", operation.layout.revision + 1);
    } catch (error) {
      this.error = gadgetErrorCode(error);
      if (error instanceof GadgetApiError && error.status < 500) this.operation = null;
    } finally {
      this.saving = false;
      this.view.changed();
    }
  }

  private clearDraft() {
    this.draft = null;
    this.dirty = false;
    this.history.length = 0;
  }

  private adopt(layout: unknown, source: "save" | "reload", expectedRevision?: number) {
    const snapshot = decodeGadgetLayout(layout);
    if (!snapshot || (expectedRevision !== undefined && snapshot.revision !== expectedRevision))
      throw new GadgetApiError("unavailable", 502);
    this.saved = snapshot;
    this.operation = null;
    this.clearDraft();
    this.error = null;
    this.view.adopted(source);
  }

  private async read<T>(fetch: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void) {
    if (this.loading || this.saving) return;
    const read = this.reads.start();
    this.loading = true;
    try {
      const value = await fetch(AbortSignal.any([read.signal, AbortSignal.timeout(30000)]));
      if (read.isCurrent()) apply(value);
    } catch (error) {
      if (read.isCurrent()) this.error = gadgetErrorCode(error);
    } finally {
      if (read.isCurrent()) {
        this.loading = false;
        this.view.changed();
      }
    }
  }
}
