import { contentSha256 } from "../../shared/packages/digest.js";
import type { SkillCategoryFilter } from "../../shared/skill-workspace/model.js";
import type { TemplateCatalogPage, TemplateRegistry } from "../../shared/templates/catalog.js";
import type { TemplateDomain } from "../../shared/templates/domain.js";
import { templateSections, type TemplateSection } from "../../shared/templates/sections.js";
import { TemplateCatalogError } from "./errors.js";

export interface TemplateCatalogQuery {
  view?: "gallery" | "versions";
  section?: TemplateSection;
  domain?: TemplateDomain;
  engine?: string;
  format?: string;
  registry?: TemplateRegistry;
  type?: string;
  category?: string;
  state?: "all" | "enabled" | "disabled" | "removed";
  search?: string;
  cursor?: string;
  limit?: number;
  lineages?: readonly string[];
  categoryFilter?: SkillCategoryFilter;
  personalRevision?: number;
  order?: "identity" | "purpose";
}

export function templateCatalogQuery(query: TemplateCatalogQuery) {
  const {
    registry,
    view = "versions",
    section,
    domain,
    engine = "",
    format = "",
    type = "",
    category = "",
    state = "all",
    search = "",
    cursor,
    limit = 40,
    lineages,
    categoryFilter,
    personalRevision,
    order = "identity",
  } = query;
  if (
    !["gallery", "versions"].includes(view) ||
    !["identity", "purpose"].includes(order) ||
    (section !== undefined && !templateSections.includes(section)) ||
    (domain !== undefined && !["skills", "publishing"].includes(domain)) ||
    (engine !== "" && !["hexo", "docusaurus"].includes(engine)) ||
    typeof format !== "string" ||
    format.length > 64 ||
    /[\p{Cc}\p{Cf}]/u.test(format) ||
    (registry !== undefined &&
      !["builtin", "portable", "presentation", "skills", "native", "native-slides"].includes(registry)) ||
    typeof type !== "string" ||
    type.length > 100 ||
    typeof category !== "string" ||
    category.length > 64 ||
    typeof search !== "string" ||
    search.length > 200 ||
    /[\p{Cc}\p{Cf}]/u.test(type + category + search) ||
    !["all", "enabled", "disabled", "removed"].includes(state) ||
    (lineages !== undefined &&
      (!Array.isArray(lineages) ||
        lineages.length > 2000 ||
        lineages.some((key) => typeof key !== "string" || key.length > 1400))) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new TemplateCatalogError("invalidQuery");
  // The key order is part of the existing cursor encoding.
  return {
    cursor,
    binding: {
      view,
      section,
      domain,
      engine,
      format,
      registry,
      type,
      category,
      state,
      search,
      limit,
      lineages,
      categoryFilter,
      personalRevision,
      order,
    },
  };
}

export type CatalogSelection = ReturnType<typeof templateCatalogQuery>["binding"];

export async function catalogCursorBinding(
  revisions: TemplateCatalogPage["revisions"],
  query: CatalogSelection,
  actor?: string,
) {
  return contentSha256(JSON.stringify({ revisions, ...query, ...(actor === undefined ? {} : { actor }) }));
}

export function catalogCursorOffset(cursor: string | undefined, binding: string) {
  let offset = 0;
  if (cursor !== undefined) {
    try {
      if (typeof cursor !== "string" || cursor.length > 1000 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) throw Error();
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (
        !parsed ||
        Object.keys(parsed).sort().join(",") !== "binding,offset" ||
        !Number.isSafeInteger(parsed.offset) ||
        parsed.offset < 0
      )
        throw Error();
      if (parsed.binding !== binding) throw new TemplateCatalogError("catalogChanged");
      offset = parsed.offset;
    } catch (error) {
      if (error instanceof TemplateCatalogError) throw error;
      throw new TemplateCatalogError("invalidQuery");
    }
  }
  return offset;
}

export function nextCatalogCursor(binding: string, offset: number, total: number) {
  return offset < total ? Buffer.from(JSON.stringify({ binding, offset })).toString("base64url") : null;
}
