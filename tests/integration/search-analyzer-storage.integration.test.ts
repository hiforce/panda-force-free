import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetadataStore } from "../../src/shared/async-value.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { mysqlSearchModule } from "../../src/server/database/modules/search.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { MySQLMetadataContext } from "../../src/server/knowledge/storage/mysql-context.js";
import { ENGLISH_ANALYZER } from "../../src/server/search/analyzers/english.js";
import { AnalyzerStore } from "../../src/server/search/analyzers/store.js";
import { openSearchDatabase } from "../../src/server/search/storage/database.js";
import { MySQLAnalyzerStore } from "../../src/server/search/storage/mysql-analyzer-store.js";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";

type Store = MetadataStore<Pick<AnalyzerStore, "initialize" | "list" | "review" | "install" | "export">>;

const analyzer = (id: string, word: string) => ({
  ...ENGLISH_ANALYZER,
  id: "fixture." + id,
  stopWords: [word],
});

async function verifyAnalyzerStorage(first: Store, second: Store) {
  await Promise.all([first.initialize(), second.initialize()]);
  expect((await first.list()).map(({ reference }) => reference)).toEqual(["panda.english@1.0.0"]);
  expect(await second.export("panda.english@1.0.0")).toEqual(ENGLISH_ANALYZER);

  const firstVersion = analyzer("shared", "first");
  const secondVersion = analyzer("shared", "second");
  const origin = { kind: "fixture" };
  const reviewed = await first.review("owner-a", [analyzer("left", "left"), firstVersion], origin);
  const oldDigest = createHash("sha256")
    .update(JSON.stringify({ packages: reviewed.packages, origin }))
    .digest("hex");
  expect(reviewed.digest).toBe(oldDigest);
  await expect(second.install("other-owner", reviewed.digest)).rejects.toMatchObject({ code: "notFound", status: 404 });

  const other = await second.review("owner-b", [analyzer("right", "right"), secondVersion], origin);
  const competing = await Promise.allSettled([
    first.install("owner-a", reviewed.digest),
    second.install("owner-b", other.digest),
  ]);
  expect(competing.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  const rejected = competing.find((result) => result.status === "rejected");
  expect(rejected?.reason).toMatchObject({ code: "conflict", status: 409 });

  const firstWon = competing[0]?.status === "fulfilled";
  const installed = await first.list();
  expect(installed.map(({ reference }) => reference)).toEqual([
    firstWon ? "fixture.left@1.0.0" : "fixture.right@1.0.0",
    "fixture.shared@1.0.0",
    "panda.english@1.0.0",
  ]);
  expect(await second.export("fixture.shared@1.0.0")).toEqual(firstWon ? firstVersion : secondVersion);
  expect(await first.install(firstWon ? "owner-a" : "owner-b", firstWon ? reviewed.digest : other.digest)).toEqual(
    installed,
  );
}

test("SQLite seeds once and keeps analyzer installs atomic across concurrent readers", async () => {
  const root = await mkdtemp(join(tmpdir(), "analyzer-sqlite-"));
  const file = join(root, "search.sqlite");
  const first = openSearchDatabase(file);
  const second = openSearchDatabase(file);
  try {
    await verifyAnalyzerStorage(new AnalyzerStore(first, root), new AnalyzerStore(second, root));
  } finally {
    first.close();
    second.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "MySQL uses the same analyzer bytes and serializes conflicting installs through the native search fence",
  async () => {
    const database = await isolatedMySQLDatabase("analyzer");
    const root = await mkdtemp(join(tmpdir(), "analyzer-mysql-"));
    try {
      await new DatabaseRegistry().register(mysqlSearchModule).upgrade(new MySQLSchemaConnection(database.sql));
      await verifyAnalyzerStorage(
        new MySQLAnalyzerStore(new MySQLMetadataContext(database.sql, "search"), root),
        new MySQLAnalyzerStore(new MySQLMetadataContext(database.sql, "search"), root),
      );
    } finally {
      await database.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
