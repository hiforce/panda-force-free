import { SearchError } from "../../../shared/search/contracts.js";
import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import {
  analyzerInstallation,
  AnalyzerPackageContent,
  englishAnalyzerReference,
  readAnalyzerRow,
  type AnalyzerRow,
} from "../analyzers/package-content.js";

export class MySQLAnalyzerStore {
  private readonly packages: AnalyzerPackageContent;

  constructor(
    private readonly db: MySQLMetadataContext,
    root: string,
  ) {
    this.packages = new AnalyzerPackageContent(root);
  }

  async initialize() {
    if (
      await this.db.one("SELECT reference FROM panda_force_search_analyzers WHERE reference=?", [
        englishAnalyzerReference,
      ])
    )
      return;
    const { digest, descriptor } = await this.packages.seedEnglish();
    await this.db.execute("INSERT IGNORE INTO panda_force_search_analyzers VALUES(?,?,?)", [
      englishAnalyzerReference,
      digest,
      descriptor,
    ]);
  }

  async list() {
    return (
      await this.db.all<AnalyzerRow>("SELECT reference,descriptor FROM panda_force_search_analyzers ORDER BY reference")
    ).map(readAnalyzerRow);
  }

  async resolve(reference: string) {
    const row = await this.db.one<{ digest: string }>(
      "SELECT digest FROM panda_force_search_analyzers WHERE reference=?",
      [reference],
    );
    if (!row) throw new SearchError("configuration", 409);
    return this.packages.resolve(reference, row.digest);
  }

  async review(owner: string, value: unknown, origin: Record<string, unknown>) {
    const staged = await this.packages.review(value, origin);
    await this.db.execute("INSERT IGNORE INTO panda_force_search_analyzer_reviews VALUES(?,?,?)", [
      owner,
      staged.digest,
      Date.now(),
    ]);
    return staged;
  }

  async install(owner: string, hash: string) {
    await this.requireReview(owner, hash);
    const bundle = await this.packages.read(hash);
    return this.db.atomic(async () => {
      await this.requireReview(owner, hash);
      const additions = analyzerInstallation(await this.list(), bundle.packages);
      for (const { reference, descriptor } of additions)
        await this.db.execute("INSERT INTO panda_force_search_analyzers VALUES(?,?,?)", [reference, hash, descriptor]);
      return this.list();
    });
  }

  async export(reference: string) {
    return (await this.resolve(reference)).descriptor;
  }

  private async requireReview(owner: string, hash: string) {
    if (
      !/^[a-f0-9]{64}$/.test(hash) ||
      !(await this.db.one("SELECT digest FROM panda_force_search_analyzer_reviews WHERE owner=? AND digest=?", [
        owner,
        hash,
      ]))
    )
      throw new SearchError("notFound", 404);
  }
}
