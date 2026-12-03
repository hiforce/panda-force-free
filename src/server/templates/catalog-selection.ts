import { skillCategoryPredicate } from "../../shared/skill-workspace/model.js";
import { managedTemplateKey, templateLineageKey, type ManagedTemplate } from "../../shared/templates/catalog.js";
import { templateInDomain } from "../../shared/templates/domain.js";
import { templateInSection, templateSections } from "../../shared/templates/sections.js";
import type { CatalogSelection } from "./catalog-query.js";
import { TemplateCatalogError } from "./errors.js";
import { galleryTemplates } from "./gallery.js";

function assertUniqueCatalogKeys(all: readonly ManagedTemplate[]) {
  const keys = new Set<string>();
  for (const item of all) {
    if (item.key !== managedTemplateKey(item.reference) || keys.has(item.key))
      throw new TemplateCatalogError("unavailable");
    keys.add(item.key);
  }
}

function catalogOrder(all: readonly ManagedTemplate[], order: CatalogSelection["order"]) {
  if (order === "identity")
    return (a: ManagedTemplate, b: ManagedTemplate) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const purposeOrder = new Map(
    all.map((item, index) => {
      const rank = templateSections.findIndex((section) => templateInSection(item, section));
      return [item.key, { rank: rank < 0 ? templateSections.length : rank, index }] as const;
    }),
  );
  return (a: ManagedTemplate, b: ManagedTemplate) => {
    const first = purposeOrder.get(a.key)!;
    const second = purposeOrder.get(b.key)!;
    return first.rank - second.rank || first.index - second.index;
  };
}

export function selectCatalogTemplates(all: ManagedTemplate[], query: CatalogSelection) {
  assertUniqueCatalogKeys(all);
  const {
    category,
    categoryFilter,
    domain,
    engine,
    format,
    lineages,
    order,
    registry,
    search,
    section,
    state,
    type,
    view,
  } = query;
  const needle = search.toLowerCase();
  const selectedLineages = lineages ? new Set(lineages) : null;
  const inCategory = categoryFilter && skillCategoryPredicate(categoryFilter);
  const candidates = view === "gallery" ? galleryTemplates(all, state === "removed") : all;
  return candidates
    .filter(
      (item) =>
        (!domain || templateInDomain(item, domain)) &&
        (!selectedLineages || selectedLineages.has(templateLineageKey(item.reference))) &&
        (!inCategory ||
          inCategory(templateLineageKey(item.reference), (section) => templateInSection(item, section))) &&
        (!registry || item.reference.registry === registry) &&
        (!section || templateInSection(item, section)) &&
        (!engine || item.compatibility.engines.some((value) => value === engine)) &&
        (!format ||
          item.compatibility.formats.some(
            // Threads are a Post composition; Article remains a separate publication type.
            (value) => value === format || (format === "x-post" && value === "x-thread"),
          )) &&
        (!type || item.templateType === type) &&
        (!category || item.categories.includes(category)) &&
        (state === "all"
          ? !item.state.removed
          : state === "removed"
            ? item.state.removed
            : !item.state.removed && item.state.enabled === (state === "enabled")) &&
        (!needle ||
          JSON.stringify({ label: item.label, reference: item.reference, publisher: item.publisher })
            .toLowerCase()
            .includes(needle)),
    )
    .sort(catalogOrder(all, order));
}
