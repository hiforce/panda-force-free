import type { ProductProject } from "../../shared/data-contracts.js";

export type ProjectDirectorySort = "updated" | "name" | "sessions";

interface DirectoryOptions {
  query?: string;
  filter?: "all" | "pinned";
  sort?: ProjectDirectorySort;
  page?: number;
  pinned(id: string): boolean;
  compare(a: string, b: string): number;
}

type DirectoryProject = Readonly<Pick<ProductProject, "id" | "name" | "code" | "description" | "updatedAt">> & {
  readonly threads: readonly unknown[];
};

export function projectDirectorySort(value: unknown): ProjectDirectorySort {
  return value === "name" || value === "sessions" ? value : "updated";
}

export const PROJECT_PAGE_SIZE = 24;

/** Search and order the loaded catalog without extra requests for individual projects. */
export function projectDirectoryPage<Project extends DirectoryProject>(
  projects: readonly Project[],
  { query = "", filter = "all", sort = "updated", page = 1, pinned, compare }: DirectoryOptions,
) {
  const normalize = (value: string) =>
    String(value || "")
      .normalize("NFKC")
      .toLocaleLowerCase();
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const matches = projects.filter((project) => {
    if (filter === "pinned" && !pinned(project.id)) return false;
    const text = normalize([project.name, project.code, project.description].join(" "));
    return terms.every((term) => text.includes(term));
  });
  matches.sort(
    (a, b) =>
      Number(pinned(b.id)) - Number(pinned(a.id)) ||
      (sort === "updated"
        ? (b.updatedAt || 0) - (a.updatedAt || 0)
        : sort === "sessions"
          ? b.threads.length - a.threads.length
          : 0) ||
      compare(a.name, b.name) ||
      a.id.localeCompare(b.id),
  );
  const pages = Math.max(1, Math.ceil(matches.length / PROJECT_PAGE_SIZE));
  const current = Number.isSafeInteger(page) ? Math.max(1, Math.min(pages, page)) : 1;
  const start = (current - 1) * PROJECT_PAGE_SIZE;
  return {
    items: matches.slice(start, start + PROJECT_PAGE_SIZE),
    matches: matches.length,
    total: projects.length,
    pinnedCount: projects.filter((project) => pinned(project.id)).length,
    page: current,
    pages,
    start: matches.length ? start + 1 : 0,
    end: Math.min(start + PROJECT_PAGE_SIZE, matches.length),
  };
}
