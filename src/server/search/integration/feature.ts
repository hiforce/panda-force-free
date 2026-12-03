import type { SearchPersistence } from "../storage/persistence.js";
import { searchSourceDescriptor } from "../storage/registry.js";

import { VectorSealStore } from "../providers/vector-seal.js";
import { join, resolve } from "node:path";
import type { RouteContext } from "../../http/router.js";
import type { SearchSource, ApprovedKnowledgeSource } from "../ports.js";
import { SearchError } from "../../../shared/search/contracts.js";
import { searchId, searchRecord, searchText } from "../../../shared/search/validation.js";
import { SearchAudits } from "../storage/audits.js";
import { SearchAuditRunner } from "../audit/runner.js";
import { SearchJobs } from "../storage/jobs.js";
import { openSearchDatabase } from "../storage/database.js";
import { SearchSourceRegistry } from "../storage/registry.js";
import { AnalyzerStore } from "../analyzers/store.js";
import { LocalTextIndex } from "../providers/local.js";
import { ElasticsearchIndex } from "../providers/elasticsearch.js";
import type { SearchTextProjector } from "../ports.js";
import { SearchIndexer } from "../indexer.js";
import { ContentSearch } from "../service.js";
import { searchConfiguration } from "./config.js";
import { SearchConnections } from "./connections.js";
import { searchRuntime } from "./runtime.js";
import { searchRoutes } from "./routes.js";
import { reviewAnalyzers } from "./analyzer-import.js";
import { SearchEmbeddingService } from "../embeddings/service.js";
import { SearchProjectPolicies } from "../storage/project-policies.js";
import { searchReadScope } from "../content-selection.js";
import { SearchIndexResources } from "../storage/resources.js";
import { createVectorMaintenance } from "./vector-maintenance.js";
import { createSearchProjectCommands, createSearchProjectQueries } from "./project-controls.js";
export async function createSearchFeature(options: {
  stateRoot: string;
  storage?: SearchPersistence;
  appRoot: string;
  content: SearchSource;
  knowledge?: ApprovedKnowledgeSource;
  indexContent?: SearchSource;
  indexKnowledge?: ApprovedKnowledgeSource;
  owner(context: RouteContext): string;
  administrator(context: RouteContext, allowlist: string[]): boolean;
  report(error: unknown): void;
  env?: NodeJS.ProcessEnv;
}) {
  const env = options.env ?? process.env,
    config = searchConfiguration(options.stateRoot, env),
    db = options.storage ? null : openSearchDatabase(join(options.stateRoot, "data", "search.sqlite"));
  try {
    const indexRoot = resolve(env.PANDA_FORCE_SEARCH_ROOT || join(options.stateRoot, "search")),
      sources = options.storage?.sources ?? new SearchSourceRegistry(db!),
      jobs = options.storage?.jobs ?? new SearchJobs(db!),
      policies = options.storage?.policies ?? new SearchProjectPolicies(db!),
      analyzers =
        options.storage?.analyzers ?? new AnalyzerStore(db!, join(options.stateRoot, "plugins", "search-analyzers"));
    await analyzers.initialize();
    const connections =
        options.storage?.connections ??
        new SearchConnections(db!, config.connections, options.stateRoot, config.knowledge),
      instance =
        options.storage?.instance ??
        db!
          .query<
            {
              value: string;
            },
            []
          >("SELECT value FROM search_meta WHERE id='instance'")
          .get()!.value;
    const resources = options.storage?.resources ?? new SearchIndexResources(db!),
      seals = new VectorSealStore(join(indexRoot, "vectors"));
    const embeddings = new SearchEmbeddingService(
        join(options.stateRoot, "data", "embeddings.sqlite"),
        join(indexRoot, "embeddings"),
        instance,
        config.embedding,
        options.report,
        Date.now,
        options.storage?.embeddingBudget,
      ),
      local = new LocalTextIndex(
        join(indexRoot, "text"),
        join(options.appRoot, "src", "server", "search", "worker-entry.ts"),
      ),
      runtime = searchRuntime(
        sources,
        connections,
        analyzers,
        local,
        instance,
        seals,
        embeddings,
        resources,
        options.report,
      );
    const indexedContent = options.indexContent ?? options.content,
      indexedKnowledge = options.indexKnowledge ?? options.knowledge,
      indexer = new SearchIndexer(jobs, indexedContent, runtime, options.report, indexedKnowledge),
      content = new ContentSearch(jobs, options.content, runtime, () => indexer.kick(), options.knowledge),
      audits = options.storage?.audits ?? new SearchAudits(db!),
      auditRunner = new SearchAuditRunner(
        { ledger: jobs, content: indexedContent, runtime, knowledge: indexedKnowledge },
        audits,
        () => indexer.kick(),
        options.report,
      );
    const admin = (ctx: RouteContext) => {
      if (!options.administrator(ctx, config.administrators)) throw new SearchError("forbidden", 403);
    };
    const maintenance = createVectorMaintenance({
      db,
      scans: options.storage?.scans,
      scopes: options.storage ? async () => await jobs.all() : undefined,
      connections,
      sources,
      instance,
      resources,
      seals,
      admin,
      report: options.report,
    });
    const projectStorage = { sources, jobs, policies, audits, sourceContent: options.content, content };
    const projectQueries = createSearchProjectQueries({
      ...projectStorage,
      usage: (owner) => embeddings.usageAsync(owner),
    });
    const projectCommands = createSearchProjectCommands({
      ...projectStorage,
      admin,
      owner: (ctx) => options.owner(ctx),
      hasKnowledge: Boolean(options.knowledge),
      requestAudit: (scope) => auditRunner.request(scope),
      kick: () => indexer.kick(),
    });
    const api = {
      ...maintenance.api,
      ...projectCommands,
      async catalog(ctx: RouteContext) {
        const administrator = options.administrator(ctx, config.administrators);
        return {
          administrator,
          binding: await sources.binding(),
          sources: administrator ? await sources.list() : [],
          connections: administrator ? await connections.list() : [],
          knowledge: administrator ? await connections.knowledge() : [],
          analyzers: administrator ? await analyzers.list() : [],
        };
      },
      async query(ctx: RouteContext, input: unknown, test = false, signal = new AbortController().signal) {
        if (test) admin(ctx);
        return projectQueries.query(options.owner(ctx), input, test, signal);
      },
      async status(ctx: RouteContext, project: unknown, source?: unknown) {
        if (source !== undefined) admin(ctx);
        return projectQueries.status(options.owner(ctx), project, source);
      },
      async saveSource(ctx: RouteContext, input: unknown) {
        admin(ctx);
        const p = searchRecord(input, ["source", "revision"]);
        if (!Number.isSafeInteger(p.revision)) throw new SearchError("invalidInput");
        await runtime.available(searchSourceDescriptor(p.source, Number(p.revision)));
        const result = await sources.save(p.source, Number(p.revision), () => {});
        indexer.kick();
        return result;
      },
      async activate(ctx: RouteContext, input: unknown) {
        admin(ctx);
        const p = searchRecord(input, ["source", "revision", "sourceRevision"]),
          source = await sources.get(searchId(p.source));
        if (
          !Number.isSafeInteger(p.revision) ||
          !Number.isSafeInteger(p.sourceRevision) ||
          !(await (await runtime.text(source)).health())
        )
          throw new SearchError("configuration", 409);
        if (source.knowledge && !(await (await runtime.vectors(source))?.health()))
          throw new SearchError("configuration", 409);
        if (source.kind === "elasticsearch" && !(await jobs.hasReadyIndex(source.id, source.revision)))
          throw new SearchError("notReady", 409);
        return await sources.activate(source.id, Number(p.revision), Number(p.sourceRevision));
      },
      async health(ctx: RouteContext, input: unknown) {
        admin(ctx);
        const p = searchRecord(input, ["source"]),
          source = await sources.get(searchId(p.source));
        return {
          text: await (await runtime.text(source)).health(),
          knowledge: source.knowledge ? await (await runtime.vectors(source))?.health() : null,
        };
      },
      async addConnection(ctx: RouteContext, input: unknown) {
        admin(ctx);
        return await connections.add(input);
      },
      async addKnowledge(ctx: RouteContext, input: unknown) {
        admin(ctx);
        return await connections.addKnowledge(input);
      },
      async review(ctx: RouteContext, input: unknown, signal: AbortSignal) {
        admin(ctx);
        return reviewAnalyzers(analyzers, options.owner(ctx), input, signal);
      },
      async install(ctx: RouteContext, input: unknown) {
        admin(ctx);
        const p = searchRecord(input, ["digest"]);
        return await analyzers.install(options.owner(ctx), searchText(p.digest, 64));
      },
      async export(ctx: RouteContext, reference: string) {
        admin(ctx);
        return await analyzers.export(searchText(reference, 180));
      },
    };
    return {
      api,
      async projectMemoryText(connection: string, projector: SearchTextProjector) {
        if ((await connections.get(connection)).kind !== "elasticsearch") throw new SearchError("configuration", 409);
        return new ElasticsearchIndex(await connections.http(connection), instance, projector);
      },
      query: (owner: string, input: unknown, signal: AbortSignal) => projectQueries.query(owner, input, false, signal),
      status: (owner: string, project: unknown) => projectQueries.status(owner, project),
      rulePolicy: projectQueries.rulePolicy,
      changeRulePolicy: projectQueries.changeRulePolicy,
      routes: searchRoutes(api),
      start: () => {
        maintenance.start();
        indexer.start();
        auditRunner.start();
      },
      async changed(project: string, owner?: string) {
        for (const row of await jobs.all())
          if (
            row.project === project &&
            (project !== "personal" || !owner || row.owner === owner) &&
            row.state === "ready" &&
            (await indexedContent.head(searchReadScope(row, await jobs.settings(row)))) !== row.commitId
          )
            await jobs.wake(row.key);
        indexer.kick();
      },
      async close() {
        await maintenance.close();
        await auditRunner.close();
        await indexer.close();
        await embeddings.close();
        await local.close();
        db?.close();
      },
    };
  } catch (error) {
    db?.close();
    throw error;
  }
}
export type SearchApi = Awaited<ReturnType<typeof createSearchFeature>>["api"];
