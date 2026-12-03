import {
  TEMPLATE_LIBRARY_LIMITS,
  templateArchiveSummary,
  templateValidationSummary,
  type TemplateDefinition,
  type TemplateDraft,
  type TemplateDraftSummary,
  type TemplateLibrarySnapshot,
  type TemplateRelease,
  type TemplateReleaseSummary,
  type TemplateValidation,
} from "../../../shared/plugins/library.js";
import { canonicalPackageJson } from "../../../shared/plugins/validation.js";
import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { PluginRegistryError } from "../errors.js";
import type { InstalledPlugin } from "../ports.js";

type DraftRow = Omit<TemplateDraft, "definition" | "manifest" | "archive" | "fixtureCount" | "validation"> & {
  definition: string;
  validation: string | null;
};
type DraftSummaryRow = Omit<TemplateDraftSummary, "manifest" | "archive" | "validation"> & {
  manifest: string;
  archive: string;
  validation: string | null;
};
type ReleaseRow = Omit<TemplateRelease, "definition" | "validation"> & { definition: string; validation: string };
type ReleaseSummaryRow = Omit<TemplateReleaseSummary, "manifest" | "archive" | "validation"> & {
  manifest: string;
  archive: string;
  validation: string;
};

type Parameters = (string | number)[];
export interface LibraryQueries {
  all<R>(statement: string): StorageValue<R[]>;
  get<R>(statement: string, ...parameters: Parameters): StorageValue<R | null>;
  run(statement: string, ...parameters: Parameters): StorageValue<unknown>;
}

function decodeDraft(row: DraftRow): TemplateDraft {
  const definition = JSON.parse(row.definition) as TemplateDefinition;
  return {
    ...row,
    definition,
    manifest: definition.package.manifest,
    archive: definition.archive,
    fixtureCount: definition.fixtures.length,
    validation: row.validation ? JSON.parse(row.validation) : null,
  };
}

function libraryStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const prefix = mysql ? "panda_force_" : "";
  const drafts = prefix + "template_drafts";
  const releases = prefix + "template_releases";
  const audit = prefix + "template_library_audit";
  const json = (path: string) =>
    mysql ? `CAST(JSON_EXTRACT(definition,'${path}') AS CHAR)` : `json_extract(definition,'${path}')`;
  const projected = `${json("$.package.manifest")} AS manifest,${json("$.archive")} AS archive`;
  const fixtureCount = mysql
    ? "JSON_LENGTH(JSON_EXTRACT(definition,'$.fixtures'))"
    : "json_array_length(definition,'$.fixtures')";
  const length = mysql ? "OCTET_LENGTH(definition)" : "length(CAST(definition AS BLOB))";
  return {
    draftSummaries: `SELECT id,revision,digest,packageDigest,validation,publishedAt,updatedAt,updatedBy,${projected},${fixtureCount} AS fixtureCount FROM ${drafts} ORDER BY updatedAt DESC,id`,
    releaseSummaries: `SELECT id,version,digest,packageDigest,validation,publishedAt,publishedBy,${projected} FROM ${releases} ORDER BY publishedAt DESC,id,version LIMIT 200`,
    get: `SELECT * FROM ${drafts} WHERE id=?`,
    release: `SELECT * FROM ${releases} WHERE id=? AND version=?`,
    priorRelease: `SELECT digest FROM ${releases} WHERE id=? AND version=?`,
    draftTotal: `SELECT coalesce(sum(${length}),0) AS bytes,count(*) AS count FROM ${drafts}`,
    releaseTotal: `SELECT coalesce(sum(${length}),0) AS bytes FROM ${releases}`,
    create: `INSERT INTO ${drafts} VALUES (?,1,?,?,?,NULL,NULL,?,?)`,
    save: `UPDATE ${drafts} SET revision=revision+1,definition=?,digest=?,packageDigest=?,validation=NULL,updatedAt=?,updatedBy=? WHERE id=?`,
    validate: `UPDATE ${drafts} SET revision=revision+1,validation=?,updatedAt=?,updatedBy=? WHERE id=?`,
    archive: `INSERT INTO ${releases} VALUES (?,?,?,?,?,?,?,?)`,
    publish: `UPDATE ${drafts} SET revision=revision+1,publishedAt=?,updatedAt=?,updatedBy=? WHERE id=?`,
    remove: `DELETE FROM ${drafts} WHERE id=?`,
    audit: `INSERT INTO ${audit}(draftId,revision,action,digest,actor,createdAt) VALUES (?,?,?,?,?,?)`,
  };
}

/** A publication commits its registry receipt, draft, audit entry and immutable archive in the caller's transaction. */
export class TemplateLibraryWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly catalog: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly sql: ReturnType<typeof libraryStatements>;

  constructor(
    mode: M,
    dialect: "sqlite" | "mysql",
    private readonly queries: LibraryQueries,
    transactions: { read: StorageTransaction<M>; snapshot?: StorageTransaction<M>; write: StorageTransaction<M> },
  ) {
    this.sql = libraryStatements(dialect);
    this.reads = new StorageSession(mode, transactions.read, "template library read");
    this.catalog = transactions.snapshot
      ? new StorageSession(mode, transactions.snapshot, "template library catalog")
      : this.reads;
    this.writes = new StorageSession(mode, transactions.write, "template library write");
  }

  snapshot() {
    return this.catalog.transaction<TemplateLibrarySnapshot>(() =>
      this.catalog.step(this.queries.all<DraftSummaryRow>(this.sql.draftSummaries), (rows) => {
        const drafts = rows.map((row) => ({
          ...row,
          manifest: JSON.parse(row.manifest),
          archive: templateArchiveSummary(JSON.parse(row.archive)),
          validation: row.validation ? templateValidationSummary(JSON.parse(row.validation)) : null,
        }));
        return this.catalog.step(this.queries.all<ReleaseSummaryRow>(this.sql.releaseSummaries), (releases) => ({
          drafts,
          releases: releases.map((row) => ({
            ...row,
            manifest: JSON.parse(row.manifest),
            archive: templateArchiveSummary(JSON.parse(row.archive)),
            validation: templateValidationSummary(JSON.parse(row.validation)),
          })),
        }));
      }),
    );
  }

  get(id: string) {
    return this.reads.transaction<TemplateDraft>(() =>
      this.reads.step(this.queries.get<DraftRow>(this.sql.get, id), (row) => {
        if (!row) throw new PluginRegistryError("libraryNotFound");
        return decodeDraft(row);
      }),
    );
  }

  release(id: string, version: string) {
    return this.reads.transaction<TemplateRelease>(() =>
      this.reads.step(this.queries.get<ReleaseRow>(this.sql.release, id, version), (row) => {
        if (!row) throw new PluginRegistryError("libraryNotFound");
        return { ...row, definition: JSON.parse(row.definition), validation: JSON.parse(row.validation) };
      }),
    );
  }

  save(
    definition: TemplateDefinition,
    digest: string,
    packageDigest: string,
    id: string,
    revision: number | null,
    actor: string,
    now: number,
  ) {
    return this.writes.transaction<TemplateDraft>(() =>
      this.writes.step(revision === null ? undefined : this.mutable(id, revision), (previous) => {
        const json = canonicalPackageJson(definition);
        const bytes = Buffer.byteLength(json);
        return this.writes.step(this.queries.get<{ bytes: number; count: number }>(this.sql.draftTotal), (row) => {
          const total = row!;
          const oldBytes = previous ? Buffer.byteLength(canonicalPackageJson(previous.definition)) : 0;
          if (
            total.bytes - oldBytes + bytes > TEMPLATE_LIBRARY_LIMITS.draftBytes ||
            (revision === null && total.count >= TEMPLATE_LIBRARY_LIMITS.drafts)
          )
            throw new PluginRegistryError("libraryStorageFull");
          const write =
            revision === null
              ? this.queries.run(this.sql.create, id, json, digest, packageDigest, now, actor)
              : this.queries.run(this.sql.save, json, digest, packageDigest, now, actor, id);
          return this.writes.step(write, () => this.recordDraft(id, revision === null ? "create" : "save", actor, now));
        });
      }),
    );
  }

  validate(id: string, revision: number, report: TemplateValidation, actor: string, now: number) {
    return this.writes.transaction<TemplateDraft>(() =>
      this.writes.step(this.mutable(id, revision), (value) => {
        if (value.digest !== report.definitionDigest) throw new PluginRegistryError("libraryConflict");
        return this.writes.step(this.queries.run(this.sql.validate, JSON.stringify(report), now, actor, id), () =>
          this.recordDraft(id, "validate", actor, now),
        );
      }),
    );
  }

  publish(
    id: string,
    revision: number,
    digest: string,
    actor: string,
    now: number,
    commit: () => InstalledPlugin | StorageResult<M, InstalledPlugin>,
  ) {
    return this.writes.transaction<TemplateRelease>(() =>
      this.writes.step(this.mutable(id, revision), (value) => {
        const report = value.validation;
        if (value.digest !== digest || !report?.passed || report.definitionDigest !== digest)
          throw new PluginRegistryError("libraryUnverified");
        return this.publishVerified(value, report, actor, now, commit);
      }),
    );
  }

  private publishVerified(
    value: TemplateDraft,
    report: TemplateValidation,
    actor: string,
    now: number,
    commit: () => StorageValue<InstalledPlugin>,
  ): StorageValue<TemplateRelease> {
    const { id, version } = value.manifest;
    const { digest, packageDigest } = value;
    const json = canonicalPackageJson(value.definition);
    return this.writes.step(this.queries.get<{ digest: string }>(this.sql.priorRelease, id, version), (prior) => {
      if (prior && prior.digest !== digest) throw new PluginRegistryError("immutableVersion");
      return this.writes.step(this.queries.get<{ bytes: number }>(this.sql.releaseTotal), (total) => {
        if (!prior && total!.bytes + Buffer.byteLength(json) > TEMPLATE_LIBRARY_LIMITS.releaseBytes)
          throw new PluginRegistryError("libraryStorageFull");
        return this.writes.step(commit(), (installed) => {
          if (installed.id !== id || installed.version !== version || installed.digest !== packageDigest)
            throw new PluginRegistryError("reviewChanged");
          const archive = prior
            ? undefined
            : this.queries.run(
                this.sql.archive,
                id,
                version,
                digest,
                packageDigest,
                json,
                JSON.stringify(report),
                now,
                actor,
              );
          return this.writes.step(archive, () => this.finishPublish(value.id, id, version, actor, now));
        });
      });
    });
  }

  private finishPublish(draftId: string, id: string, version: string, actor: string, now: number) {
    return this.writes.step(this.queries.run(this.sql.publish, now, now, actor, draftId), () =>
      this.writes.step(this.recordDraft(draftId, "publish", actor, now), () => this.release(id, version)),
    );
  }

  remove(id: string, revision: number, actor: string, now: number) {
    return this.writes.transaction<void>(() =>
      this.writes.step(this.get(id), (value) => {
        if (value.revision !== revision) throw new PluginRegistryError("libraryConflict");
        const published =
          value.publishedAt === null ? undefined : this.release(value.manifest.id, value.manifest.version);
        return this.writes.step(published, (archive) => {
          if (archive && archive.digest !== value.digest) throw new PluginRegistryError("libraryConflict");
          return this.writes.step(this.recordDraft(id, "delete", actor, now), () =>
            this.writes.step(this.queries.run(this.sql.remove, id), () => undefined),
          );
        });
      }),
    );
  }

  private mutable(id: string, revision: number) {
    return this.writes.step(this.get(id), (value) => {
      if (value.revision !== revision) throw new PluginRegistryError("libraryConflict");
      if (value.publishedAt !== null) throw new PluginRegistryError("libraryPublished");
      return value;
    });
  }

  private recordDraft(id: string, action: string, actor: string, now: number) {
    return this.writes.step(this.get(id), (value) =>
      this.writes.step(
        this.queries.run(this.sql.audit, id, value.revision, action, value.digest, actor, now),
        () => value,
      ),
    );
  }
}
