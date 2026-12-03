import type { MemoryEntry, MemoryTerrain } from "../../shared/project-memory/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml } from "../i18n/index.js";

const titleFor = (entry: Pick<MemoryEntry, "key" | "title">) => entry.title ?? memoryDisplayName(entry.key);

export function memoryTerrainRelations(data: MemoryTerrain, entry: MemoryEntry, t: Translate) {
  const m = (key: MessageId) => messageHtml(key, {}, t);
  const landmarks = new Map([
    ...data.places.map(({ entry }) => [entry.id, entry] as const),
    ...data.related.map((item) => [item.id, item] as const),
  ]);
  const links = data.links.flatMap(({ from, to, kind, quote }) => {
    if (entry.id !== from && entry.id !== to) return [];
    const other = landmarks.get(from === entry.id ? to : from);
    if (!other) return [];
    const labels = {
      related: "projects.memoryRelationRelated",
      dependsOn: entry.id === from ? "projects.memoryRelationDependsOn" : "projects.memoryRelationRequiredBy",
      refines: entry.id === from ? "projects.memoryRelationRefines" : "projects.memoryRelationRefinedBy",
      sameTopic: "projects.memoryRelationSameTopic",
      sameSource: "projects.memoryRelationSameSource",
      about: "projects.memoryRelationAbout",
      participant: "projects.memoryRelationParticipant",
      destination: "projects.memoryRelationDestination",
      tookPlaceAt: entry.id === from ? "projects.memoryRelationTookPlaceAt" : "projects.memoryRelationHappenedHere",
      locatedIn: entry.id === from ? "projects.memoryRelationLocatedIn" : "projects.memoryRelationContainsPlace",
      responsible: "projects.memoryRelationResponsible",
      member: "projects.memoryRelationMember",
      family: "projects.memoryRelationFamily",
      parentOf: entry.id === from ? "projects.memoryRelationChild" : "projects.memoryRelationParent",
      maintainer: "projects.memoryRelationMaintainer",
      supports: "projects.memoryRelationSupports",
      supersedes: "projects.memoryRelationSupersedes",
    } as const;
    return [
      `<li><button type="button" class="wb-button" data-memory-related="${escape(other.id)}">
        <span><strong data-i18n-ignore>${escape(titleFor(other))}</strong><small>${m(labels[kind])}</small></span>
        ${codexIcon("chevronRight")}</button>
        ${quote ? `<details class="memory-relation-proof"><summary>${m("projects.memorySourcePosition")}</summary><blockquote data-i18n-ignore>${escape(quote)}</blockquote></details>` : ""}</li>`,
    ];
  });
  return links.length
    ? `<section class="memory-place-related"><h4>${m("projects.memoryRelatedMemories")}</h4><ul>${links.join("")}</ul></section>`
    : "";
}
export function memoryTerrainNextHops(data: MemoryTerrain, t: Translate) {
  const m = (key: MessageId) => messageHtml(key, {}, t);
  const direct = new Map(data.places.filter(({ depth }) => depth === 1).map(({ entry }) => [entry.id, entry]));
  const links = data.links;
  const items = data.places.flatMap(({ depth, entry }) => {
    if (depth !== 2) return [];
    const connection = links.find(
      ({ from, to }) => (from === entry.id && direct.has(to)) || (to === entry.id && direct.has(from)),
    );
    if (!connection) return [];
    const via = direct.get(connection.from === entry.id ? connection.to : connection.from)!;
    return [
      `<li><button type="button" class="wb-button" data-memory-related="${escape(entry.id)}">
        <span><strong data-i18n-ignore>${escape(titleFor(entry))}</strong><small>${messageHtml("projects.memoryMapVia", { title: titleFor(via) }, t)}</small></span>
        ${codexIcon("chevronRight")}</button></li>`,
    ];
  });
  return items.length
    ? `<section class="memory-place-related"><h4>${m("projects.memoryMapTwoHops")}</h4><ul>${items.join("")}</ul></section>`
    : "";
}
