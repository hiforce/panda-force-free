import { managedTemplateKey, type ManagedTemplate, type TemplateCatalogPage } from "../../shared/templates/catalog.js";
import {
  catalogCursorBinding,
  catalogCursorOffset,
  nextCatalogCursor,
  templateCatalogQuery,
  type TemplateCatalogQuery,
} from "./catalog-query.js";
import { selectCatalogTemplates } from "./catalog-selection.js";
import type { TemplateCatalogSource } from "./ports.js";
import { TemplateCatalogError } from "./errors.js";

export type { TemplateCatalogQuery } from "./catalog-query.js";

/** This read model composes native facts; it grants no installation or execution authority. */
export class TemplateCatalog {
  constructor(private sources: readonly TemplateCatalogSource[]) {
    if (new Set(sources.map((source) => source.registry)).size !== sources.length)
      throw new TemplateCatalogError("unavailable");
  }
  async get(key: string, actor: string) {
    const matches = await this.getMany([key], actor);
    if (!matches[0]) throw new TemplateCatalogError("invalidQuery");
    return matches[0];
  }
  async getMany(keys: readonly string[], actor: string) {
    if (!keys.length) return [];
    const wanted = new Set(keys);
    const registries = new Set(keys.map((key) => key.split(":")[0]));
    const sources = this.sources.filter((source) => registries.has(source.registry));
    const values = await this.readSnapshots(sources, actor);
    const matches = new Map<string, ManagedTemplate>();
    for (const item of values.flatMap((value) => value.templates))
      if (wanted.has(item.key)) {
        if (matches.has(item.key)) throw new TemplateCatalogError("unavailable");
        matches.set(item.key, item);
      }
    return keys.map((key) => {
      const item = matches.get(key);
      return item && item.key === managedTemplateKey(item.reference) ? structuredClone(item) : null;
    });
  }

  private async readSnapshots(sources: readonly TemplateCatalogSource[], actor?: string) {
    const snapshots = await Promise.all(sources.map((source) => source.read(actor)));
    if (snapshots.some((snapshot, index) => snapshot.registry !== sources[index]!.registry))
      throw new TemplateCatalogError("unavailable");
    return snapshots;
  }

  async list(query: TemplateCatalogQuery = {}, actor?: string): Promise<TemplateCatalogPage> {
    const { cursor, binding: selection } = templateCatalogQuery(query);
    const snapshots = await this.readSnapshots(this.sources, actor);
    const revisions: TemplateCatalogPage["revisions"] = {};
    for (const snapshot of snapshots) revisions[snapshot.registry] = snapshot.revision;
    const binding = await catalogCursorBinding(revisions, selection, actor);
    const offset = catalogCursorOffset(cursor, binding);
    const filtered = selectCatalogTemplates(
      snapshots.flatMap((snapshot) => snapshot.templates),
      selection,
    );
    if (offset > filtered.length) throw new TemplateCatalogError("invalidQuery");
    const end = offset + selection.limit;
    return structuredClone({
      revisions,
      templates: filtered.slice(offset, end),
      total: filtered.length,
      nextCursor: nextCatalogCursor(binding, end, filtered.length),
    });
  }
}
