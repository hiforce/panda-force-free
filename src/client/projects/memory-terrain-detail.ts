import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { isProjectMemoryScope, type MemoryEntry, type MemoryTerrain } from "../../shared/project-memory/contracts.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { createMemoryEvidencePreview } from "./memory-evidence-preview.js";
import type { MemoryBrowse } from "./memory-source-link.js";
import { memoryTerrainNextHops, memoryTerrainRelations } from "./memory-terrain-relations.js";

export function memoryTerrainAction(
  action: string,
  icon: string,
  caption: string,
  disabled = false,
  pressed?: boolean,
) {
  return `<button type="button" class="wb-button memory-map-action" data-place-action="${action}" aria-label="${escape(caption)}"
    ${disabled ? "disabled" : ""}${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}>${codexIcon(icon)}
    <span class="memory-map-action-label" aria-hidden="true">${escape(caption)}</span></button>`;
}

export const memoryPlaceTitle = (entry: Pick<MemoryEntry, "key" | "title">) =>
  entry.title ?? memoryDisplayName(entry.key);
export const memoryPlaceScope = (t: Translate, entry: MemoryEntry) =>
  isProjectMemoryScope(entry.scope) ? t("common.project") : memoryDisplayName(entry.scope);
export const visibleMemoryPlaceScope = (t: Translate, entry: MemoryEntry, data: MemoryTerrain) =>
  isProjectMemoryScope(entry.scope) && data.places.filter(({ entry: other }) => other.key === entry.key).length < 2
    ? ""
    : memoryPlaceScope(t, entry);

const eventLabels = {
  planned: "projects.memoryEventPlanned",
  occurred: "projects.memoryEventOccurred",
  cancelled: "projects.memoryEventCancelled",
} as const;

/** Owns the selected place presentation, practice and inline evidence. */
export class MemoryTerrainDetail {
  private readonly time = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });
  private readonly evidence: ReturnType<typeof createMemoryEvidencePreview>;
  private dismissed = false;
  private practice = false;
  private revealedFor: string | undefined;

  constructor(
    private readonly t: Translate,
    path: string,
    project: string,
  ) {
    this.evidence = createMemoryEvidencePreview(t, path, project);
  }

  get practicing() {
    return this.practice;
  }

  cancelEvidence() {
    this.evidence.cancel();
  }

  restorePanel() {
    this.dismissed = false;
  }

  dismissPanel() {
    this.dismissed = true;
  }

  concealAnswer() {
    this.revealedFor = undefined;
  }

  stopPractice() {
    this.practice = false;
    this.concealAnswer();
  }

  togglePractice(control: HTMLButtonElement) {
    this.practice = !this.practice;
    this.concealAnswer();
    const caption = this.t(this.practice ? "projects.memoryTerrainEndPractice" : "projects.memoryTerrainPractice");
    control.querySelector(".memory-map-action-label")!.textContent = caption;
    control.setAttribute("aria-label", caption);
    control.setAttribute("aria-pressed", String(this.practice));
    return this.practice;
  }

  reveal(host: HTMLElement, place: string, render: () => void) {
    this.revealedFor = place;
    render();
    const detail = host.querySelector<HTMLElement>("[data-memory-place-detail]");
    const focus =
      detail?.querySelector<HTMLElement>(".memory-place-value code") ??
      detail?.querySelector<HTMLElement>(".memory-place-event") ??
      detail?.querySelector<HTMLElement>(".memory-place-heading h3");
    if (focus) {
      focus.tabIndex = -1;
      focus.focus();
    }
  }

  render(detail: HTMLElement, data: MemoryTerrain, browse: MemoryBrowse) {
    const place = data.places.find(({ entry }) => entry.id === browse.place);
    this.evidence.cancel();
    if (browse.mode === "terrain") {
      detail.classList.toggle("is-empty", !place);
      detail.hidden = this.dismissed && browse.layout === "focus";
    }
    if (place && browse.mode === "evidence") {
      const { entry } = place;
      setMessageHtml(
        detail,
        `<div class="memory-evidence-flow">
        <section><h4>${this.message("projects.memorySources")}</h4>${this.evidence.sources(entry, browse)}</section>
        <section><h4 data-i18n-ignore>${escape(memoryPlaceTitle(entry))}</h4>${this.answer(entry)}</section>
        <section><h4>${this.message("projects.memoryTerrainScope")}</h4><p data-i18n-ignore>${escape(memoryPlaceScope(this.t, entry))}</p></section>
        </div>`,
      );
    } else {
      setMessageHtml(
        detail,
        place
          ? this.placeMarkup(data, place, browse)
          : `<p class="memory-place-empty">${this.message("projects.memoryTerrainChoose")}</p>`,
      );
    }
    this.evidence.bind(detail);
  }

  private placeMarkup(data: MemoryTerrain, { entry, time }: MemoryTerrain["places"][number], browse: MemoryBrowse) {
    const scope = visibleMemoryPlaceScope(this.t, entry, data);
    const showTime =
      browse.mode === "terrain" && (browse.layout === "timeline" || (browse.layout === "atlas" && !entry.event?.date));
    const when =
      time && showTime
        ? `<p>${this.message(time.source ? "projects.memoryMapSourceTime" : "projects.memoryMapSavedTime")}
      <time datetime="${new Date(time.at).toISOString()}" data-i18n-ignore>${escape(this.time.format(time.at))}</time></p>`
        : "";
    const caption = `<div class="memory-place-heading"><div><h3 data-i18n-ignore>${escape(memoryPlaceTitle(entry))}</h3>
      ${scope ? `<p data-i18n-ignore>${escape(scope)}</p>` : ""}${when}</div>
      ${memoryTerrainAction("close-place", "x", this.t("common.close"))}</div>`;
    if (this.practice && this.revealedFor !== entry.id)
      return (
        caption +
        `<p>${this.message("projects.memoryTerrainRecallHint")}</p>
        <button type="button" class="wb-button" data-place-action="reveal">${this.message("projects.memoryTerrainReveal")}</button>`
      );
    const sources =
      entry.sources.length || entry.packages?.length || entry.manual?.length
        ? `<h4>${this.message("projects.memorySources")}</h4>${this.evidence.sources(entry, browse)}`
        : "";
    return (
      caption +
      this.answer(entry) +
      sources +
      memoryTerrainRelations(data, entry, this.t) +
      (browse.layout === "focus" && browse.hops === 2 ? memoryTerrainNextHops(data, this.t) : "")
    );
  }

  private answer(entry: MemoryEntry) {
    const event = entry.event;
    const date = event?.time ?? event?.date;
    const status = event
      ? `<p class="memory-place-event"><strong>${this.message(eventLabels[event.status])}</strong>${date ? ` · <span data-i18n-ignore>${escape(date)}</span>` : ""}</p>`
      : "";
    if (entry.entity && entry.value === memoryPlaceTitle(entry)) return status;
    return status + `<p class="memory-place-value"><code data-i18n-ignore>${escape(entry.value ?? "")}</code></p>`;
  }

  private message(key: MessageId) {
    return messageHtml(key, {}, this.t);
  }
}
