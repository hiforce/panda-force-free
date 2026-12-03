import type { Database } from "bun:sqlite";
import { SearchError } from "../../../shared/search/contracts.js";
import {
  analyzerInstallation,
  AnalyzerPackageContent,
  englishAnalyzerReference,
  readAnalyzerRow,
  type AnalyzerRow,
} from "./package-content.js";

export class AnalyzerStore {
  private readonly packages: AnalyzerPackageContent;

  constructor(
    private readonly db: Database,
    root: string,
  ) {
    this.packages = new AnalyzerPackageContent(root);
  }

  async initialize() {
    if (this.db.query("SELECT reference FROM search_analyzers WHERE reference=?").get(englishAnalyzerReference)) return;
    const { digest, descriptor } = await this.packages.seedEnglish();
    this.db
      .query("INSERT OR IGNORE INTO search_analyzers VALUES(?,?,?)")
      .run(englishAnalyzerReference, digest, descriptor);
  }

  list() {
    return this.db
      .query<AnalyzerRow, []>("SELECT reference,descriptor FROM search_analyzers ORDER BY reference")
      .all()
      .map(readAnalyzerRow);
  }

  async resolve(reference: string) {
    const row = this.db
      .query<{ digest: string }, [string]>("SELECT digest FROM search_analyzers WHERE reference=?")
      .get(reference);
    if (!row) throw new SearchError("configuration", 409);
    return this.packages.resolve(reference, row.digest);
  }

  async review(owner: string, value: unknown, origin: Record<string, unknown>) {
    const staged = await this.packages.review(value, origin);
    this.db.query("INSERT OR IGNORE INTO search_analyzer_reviews VALUES(?,?,?)").run(owner, staged.digest, Date.now());
    return staged;
  }

  async install(owner: string, hash: string) {
    this.requireReview(owner, hash);
    const bundle = await this.packages.read(hash);
    this.db
      .transaction(() => {
        this.requireReview(owner, hash);
        const additions = analyzerInstallation(this.list(), bundle.packages);
        for (const { reference, descriptor } of additions)
          this.db.query("INSERT INTO search_analyzers VALUES(?,?,?)").run(reference, hash, descriptor);
      })
      .immediate();
    return this.list();
  }

  async export(reference: string) {
    return (await this.resolve(reference)).descriptor;
  }

  private requireReview(owner: string, hash: string) {
    if (
      !/^[a-f0-9]{64}$/.test(hash) ||
      !this.db.query("SELECT digest FROM search_analyzer_reviews WHERE owner=? AND digest=?").get(owner, hash)
    )
      throw new SearchError("notFound", 404);
  }
}
