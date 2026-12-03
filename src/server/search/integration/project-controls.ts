import type { RouteContext } from "../../http/router.js";
import type { SearchScope, SearchMode } from "../../../shared/search/contracts.js";
import { SearchError } from "../../../shared/search/contracts.js";
import { searchId, searchRecord, searchText, DEFAULT_SEARCH_SETTINGS } from "../../../shared/search/validation.js";
import type { SearchSource } from "../ports.js";
import type { SearchPersistence } from "../storage/persistence.js";
import type { SearchEmbeddingService } from "../embeddings/service.js";
import type { SearchAuditRunner } from "../audit/runner.js";
import type { ContentSearch } from "../service.js";
import { knowledgeReason, pathSelected } from "../snippets.js";
import { searchReadScope } from "../content-selection.js";

interface ProjectStorage extends Pick<SearchPersistence, "sources" | "jobs" | "policies" | "audits"> {
  sourceContent: SearchSource;
  content: Pick<ContentSearch, "query" | "configure">;
}

/** Owner admission and binding validation apply to both HTTP and application queries. */
export function createSearchProjectQueries({
  sources,
  jobs,
  policies,
  audits,
  sourceContent,
  content,
  usage,
}: ProjectStorage & {
  usage: SearchEmbeddingService["usageAsync"];
}) {
  const inflight = new Map<string, number>();
  const query = async (owner: string, input: unknown, test: boolean, signal: AbortSignal) => {
    const p = searchRecord(
        input,
        test ? ["project", "source", "query", "mode", "cursor"] : ["project", "query", "mode", "cursor"],
      ),
      binding = await sources.binding(),
      s: SearchScope = { owner, project: searchId(p.project), source: test ? searchId(p.source) : binding.source! },
      count = inflight.get(s.owner) ?? 0;
    if (count >= 2) throw new SearchError("limit", 429);
    inflight.set(s.owner, count + 1);
    try {
      const result = await content.query(
        s,
        searchText(p.query),
        p.mode === undefined ? "text" : (p.mode as SearchMode),
        p.cursor === undefined ? undefined : searchText(p.cursor, 500),
        signal,
      );
      if (!test && (await sources.binding()).revision !== binding.revision) throw new SearchError("indexChanged", 409);
      return result;
    } finally {
      const left = (inflight.get(s.owner) ?? 1) - 1;
      if (left > 0) inflight.set(s.owner, left);
      else inflight.delete(s.owner);
    }
  };
  const readStatus = async (owner: string, project: unknown, source?: unknown) => {
    const s: SearchScope = {
      owner,
      project: searchId(project),
      source: source === undefined ? (await sources.binding()).source! : searchId(source),
    };
    await sourceContent.authorize(s);
    const sourceDefinition = await sources.get(s.source);
    const row = await jobs.get(s);
    return {
      ...(await jobs.view(row)),
      projectPolicy: await policies.summary(s),
      source: s.source,
      audit: await audits.view(row, sourceDefinition.revision),
      ...(sourceDefinition.knowledge ? { embedding: await usage(owner) } : {}),
    };
  };
  const rulePolicy = async (owner: string, project: string) => {
    const view = await readStatus(owner, project);
    return {
      id: view.source,
      revision: view.revision,
      state: view.state,
      enabled: view.settings.enabled && view.settings.vector,
      rules: view.settings.knowledge,
    };
  };
  async function changeRulePolicy(
    owner: string,
    project: string,
    id: string | undefined,
    revision: number,
    input: unknown,
    signal: AbortSignal,
  ) {
    const binding = await sources.binding();
    const source = binding.source;
    if (!source) throw new SearchError("configuration", 409);
    if (id !== undefined && id !== source) throw new SearchError("notFound", 404);
    const s = { owner, project: searchId(project), source };
    await sourceContent.authorize(s);
    const row = await jobs.get(s);
    const settings = structuredClone(row ? await jobs.settings(row) : DEFAULT_SEARCH_SETTINGS);
    const fields = searchRecord(input, ["mode", "documents", "subtrees", "exclude"]);
    settings.knowledge = { ...settings.knowledge, ...fields };
    if ((await sources.binding()).revision !== binding.revision) throw new SearchError("indexChanged", 409);
    signal.throwIfAborted();
    const next = await jobs.view(await content.configure(s, settings, revision));
    return {
      id: source,
      revision: next.revision,
      state: next.state,
      enabled: next.settings.enabled && next.settings.vector,
      rules: next.settings.knowledge,
    };
  }
  return { query, status: readStatus, rulePolicy, changeRulePolicy };
}

/** Project configuration and indexing actions use the current route identity and source. */
export function createSearchProjectCommands({
  sources,
  jobs,
  policies,
  audits,
  sourceContent,
  content,
  admin,
  owner,
  hasKnowledge,
  requestAudit,
  kick,
}: ProjectStorage & {
  admin(context: RouteContext): void;
  owner(context: RouteContext): string;
  hasKnowledge: boolean;
  requestAudit: SearchAuditRunner["request"];
  kick(): void;
}) {
  const scope = async (ctx: RouteContext, project: unknown, source?: unknown): Promise<SearchScope> => ({
    owner: owner(ctx),
    project: searchId(project),
    source: source === undefined ? (await sources.binding()).source! : searchId(source),
  });
  return {
    async previousSettings(ctx: RouteContext, project: unknown, source: unknown, offset: unknown) {
      admin(ctx);
      const s = await scope(ctx, project, source);
      await sourceContent.authorize(s);
      const page = await policies.page(s, Number(offset));
      await sourceContent.authorize(s);
      return page;
    },
    async audit(ctx: RouteContext, input: unknown) {
      admin(ctx);
      const p = searchRecord(input, ["project", "source"]),
        s = await scope(ctx, p.project, p.source);
      await sourceContent.authorize(s);
      const row = await jobs.get(s);
      if (!row) throw new SearchError("notFound", 404);
      if (!(await jobs.settings(row)).enabled || !(await requestAudit(s))) throw new SearchError("notReady", 409);
      return await audits.view(await jobs.get(s), (await sources.get(s.source)).revision);
    },
    async configure(ctx: RouteContext, input: unknown) {
      admin(ctx);
      const p = searchRecord(input, ["project", "source", "settings", "revision"]);
      if (!Number.isSafeInteger(p.revision)) throw new SearchError("invalidInput");
      if (p.settings && typeof p.settings === "object" && "vector" in p.settings && p.settings.vector && !hasKnowledge)
        throw new SearchError("configuration", 409);
      return await jobs.view(
        await content.configure(await scope(ctx, p.project, p.source), p.settings, Number(p.revision)),
      );
    },
    async retry(ctx: RouteContext, input: unknown) {
      admin(ctx);
      const p = searchRecord(input, ["project", "source"]),
        s = await scope(ctx, p.project, p.source);
      await sourceContent.authorize(s);
      await jobs.rebuild(s);
      kick();
      return await jobs.view(await jobs.get(s));
    },
    async preview(ctx: RouteContext, input: unknown) {
      admin(ctx);
      const p = searchRecord(input, ["project", "source"]),
        s = await scope(ctx, p.project, p.source),
        row = await jobs.get(s),
        settings = row ? await jobs.settings(row) : DEFAULT_SEARCH_SETTINGS,
        selected = searchReadScope(s, settings),
        snapshot = await (sourceContent.metadata ? sourceContent.metadata(selected) : sourceContent.snapshot(selected));
      return {
        commit: snapshot.commit,
        total: snapshot.documents.length,
        documents: snapshot.documents.slice(0, 1000).map((d) => ({
          id: d.id,
          title: d.title,
          path: d.path,
          kind: d.kind ?? "document",
          selected: settings.enabled && settings.fulltext && pathSelected(d.path, settings.include, settings.exclude),
          ancestors: d.ancestors,
          reason: d.kind && d.kind !== "document" ? "manual" : knowledgeReason(d, settings.knowledge),
          eligible:
            (!d.kind || d.kind === "document") &&
            settings.enabled &&
            settings.vector &&
            pathSelected(d.path, settings.include, settings.exclude),
        })),
        truncated: snapshot.documents.length > 1000,
      };
    },
    async manual(ctx: RouteContext, input: unknown) {
      admin(ctx);
      if (!hasKnowledge) throw new SearchError("configuration", 409);
      const p = searchRecord(input, ["project", "source", "document", "enabled", "revision"]),
        s = await scope(ctx, p.project, p.source),
        id = searchId(p.document);
      if (typeof p.enabled !== "boolean" || !Number.isSafeInteger(p.revision)) throw new SearchError("invalidInput");
      if (!(await sourceContent.current(searchReadScope(s, DEFAULT_SEARCH_SETTINGS), [id])).length)
        throw new SearchError("notFound", 404);
      const row = await jobs.get(s),
        settings = structuredClone(row ? await jobs.settings(row) : DEFAULT_SEARCH_SETTINGS);
      settings.enabled = true;
      settings.vector = true;
      if (p.enabled) {
        settings.knowledge.documents = [...new Set([...settings.knowledge.documents, id])];
        settings.knowledge.exclude = settings.knowledge.exclude.filter((x) => x !== id);
      } else {
        settings.knowledge.documents = settings.knowledge.documents.filter((x) => x !== id);
        settings.knowledge.exclude = [...new Set([...settings.knowledge.exclude, id])];
      }
      return await jobs.view(await content.configure(s, settings, Number(p.revision)));
    },
  };
}
