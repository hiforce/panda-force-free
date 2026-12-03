import type { Translate } from "../../shared/i18n/messages.js";
import type { SavedSourceKind } from "../../shared/content-sources/contracts.js";
import { SAVED_SOURCE_KINDS } from "../../shared/content-sources/selection.js";
import { setMessageHtml } from "../i18n/index.js";
import { SearchResults } from "../ui/search-results.js";
import { renderPanelStatus } from "../ui/panel-status.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { KnowledgePanelContext, KnowledgeSourceChoice } from "./source-types.js";
import type { KnowledgePendingSubmission } from "./submission.js";
import { knowledgeSourcesHtml, sourceKindMessage } from "./source-view.js";
import { readKnowledgeSources, sourceCatalogFailure, sourceCatalogRange } from "./source-catalog.js";

/** Selection survives filters and pages; only read-only metadata is loaded and late requests cannot replace a newer page. */
export class KnowledgeSourcePicker {
  private readonly selected = new Map<
    string,
    Pick<KnowledgeSourceChoice, "id" | "title"> & Partial<Pick<KnowledgeSourceChoice, "kind">>
  >();
  private rows: KnowledgeSourceChoice[] = [];
  private offset = 0;
  private next: number | null = null;
  private head: string | undefined;
  private query = "";
  private kind: SavedSourceKind = "document";
  private disabled = true;
  private busy = false;
  private loaded = false;
  private readonly results: SearchResults;
  constructor(
    private readonly host: HTMLElement,
    private readonly context: KnowledgePanelContext,
    private readonly t: Translate,
    signal: AbortSignal,
    pending: KnowledgePendingSubmission | null,
    private readonly changed: () => void,
  ) {
    this.results = new SearchResults(
      {
        list: this.get("[data-knowledge-sources]"),
        status: this.get("[data-source-notice]"),
        more: this.get<HTMLButtonElement>("[data-source-next]"),
      },
      () => !signal.aborted,
      t,
      signal,
    );
    const known: KnowledgeSourceChoice[] = [
      ...(context.documents ?? []).map((row) => ({ ...row, kind: "document" as const })),
      ...(context.sources ?? []),
    ];
    const initial = pending?.ids ?? context.selected;
    for (const id of initial) this.selected.set(id, known.find((row) => row.id === id) ?? { id, title: id });
    this.kind = this.selected.values().next().value?.kind ?? pending?.contentKinds?.[0] ?? "document";
    this.get<HTMLSelectElement>("[data-source-kind]").value = this.kind;
    this.rows = known.filter((row) => row.kind === this.kind).slice(0, 100);
    this.get<HTMLSelectElement>("[data-source-kind]").onchange = (event) => {
      this.kind = (event.target as HTMLSelectElement).value as SavedSourceKind;
      this.head = undefined;
      this.rows = [];
      void this.load(0);
    };
    this.get<HTMLInputElement>("[data-knowledge-filter]").oninput = (event) => {
      this.query = (event.target as HTMLInputElement).value;
      this.head = undefined;
      this.loaded = false;
      this.busy = true;
      this.controls();
      this.changed();
      this.results.schedule(() => void this.load(0), 200, "knowledge.loading", false);
    };
    this.get("[data-knowledge-sources]").onchange = (event) => {
      const input = event.target as HTMLInputElement,
        row = this.rows.find((row) => row.id === input.value);
      if (!row || this.disabled || this.busy) return;
      if (!input.checked) this.selected.delete(row.id);
      else if (this.selected.size < 32) this.selected.set(row.id, { ...row });
      else this.results.status("knowledge.selectionLimit");
      this.render();
      this.changed();
    };
    this.get("[data-source-selected-list]").onclick = (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-source-remove]");
      if (!button || this.disabled || this.busy) return;
      this.selected.delete(button.dataset.sourceRemove!);
      this.render();
      this.changed();
    };
    this.get("[data-source-clear]").onclick = () => {
      if (this.disabled || this.busy) return;
      this.selected.clear();
      this.render();
      this.changed();
    };
    this.get("[data-source-reload]").onclick = () => {
      this.head = undefined;
      void this.load(0);
    };
    this.get("[data-source-previous]").onclick = () => void this.load(Math.max(0, this.offset - 100));
    this.get("[data-source-next]").onclick = () => {
      if (this.next !== null) void this.load(this.next);
    };
    signal.addEventListener("abort", () => this.results.cancel(), { once: true });
    this.render();
  }
  get ready() {
    return this.loaded && !this.busy;
  }
  get selection() {
    const values = [...this.selected.values()],
      kinds = SAVED_SOURCE_KINDS.filter((kind) => values.some((row) => row.kind === kind));
    return {
      ids: values.map((row) => row.id).sort(),
      ...(kinds.some((kind) => kind !== "document") ? { contentKinds: kinds } : {}),
    };
  }
  setDisabled(value: boolean) {
    this.disabled = value;
    this.controls();
  }
  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.host.querySelector<T>(selector)!;
  }
  private controls() {
    this.get<HTMLFieldSetElement>("[data-source-fields]").disabled = this.disabled;
    for (const input of this.get("[data-knowledge-sources]").querySelectorAll<HTMLInputElement>("input"))
      input.disabled = this.busy;
    this.get<HTMLButtonElement>("[data-source-previous]").disabled = this.busy || !this.loaded || this.offset === 0;
    this.get<HTMLButtonElement>("[data-source-next]").disabled = this.busy || !this.loaded || this.next === null;
    this.get<HTMLButtonElement>("[data-source-clear]").disabled = this.busy || !this.selected.size;
    const paged = this.offset > 0 || this.next !== null;
    this.get<HTMLButtonElement>("[data-source-previous]").hidden = !paged;
    this.get<HTMLButtonElement>("[data-source-next]").hidden = !paged;
  }
  private render() {
    const list = this.get("[data-knowledge-sources]");
    if (this.rows.length) setMessageHtml(list, knowledgeSourcesHtml(this.rows, new Set(this.selected.keys()), this.t));
    else renderPanelStatus(list, this.busy ? "knowledge.loading" : "knowledge.sourceEmpty", this.t);
    this.get("[data-source-summary]").textContent = this.t("knowledge.sourceSelected", { count: this.selected.size });
    this.get("[data-source-selected]").hidden = !this.selected.size;
    setMessageHtml(
      this.get("[data-source-selected-list]"),
      [...this.selected.values()]
        .map(
          (row) =>
            `<div class="knowledge-selected-source"><span data-i18n-ignore>${e(row.title)}</span>${row.kind ? `<small>${e(this.t(sourceKindMessage[row.kind]))}</small>` : ""}<button type="button" class="wb-button" data-source-remove="${e(row.id)}" aria-label="${e(this.t("knowledge.sourceRemove", { title: row.title }))}">×</button></div>`,
        )
        .join(""),
    );
    this.controls();
  }
  async load(offset = 0) {
    const read = this.results.start("knowledge.loading");
    this.busy = true;
    this.loaded = false;
    this.controls();
    this.changed();
    try {
      const page = await readKnowledgeSources(
        {
          project: this.context.project,
          kind: this.kind,
          search: this.query,
          offset,
          head: this.head,
        },
        read.signal,
      );
      if (!read.current()) return;
      this.rows = page.sources;
      this.head = page.head;
      this.offset = offset;
      this.next = page.nextOffset;
      this.loaded = true;
      for (const row of this.rows)
        if (this.selected.has(row.id)) this.selected.set(row.id, { id: row.id, title: row.title, kind: row.kind });
      this.get("[data-source-page]").textContent = this.t("knowledge.sourcePage", sourceCatalogRange(page, offset));
      this.results.status(null);
    } catch (error) {
      if (read.current()) {
        this.rows = [];
        this.next = null;
        this.results.status(sourceCatalogFailure(error));
      }
    } finally {
      if (read.current()) {
        this.busy = false;
        this.results.settled();
        this.render();
        this.changed();
      }
    }
  }
}
