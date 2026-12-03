import type { StorageQueries } from "../../../shared/storage/queries.js";
import type {
  InstalledPortableTemplate,
  PortableInstallReceipt,
  PortableTemplateOrigin,
} from "../../../shared/templates/portable/registry.js";
import { validatePortableTemplateManifest } from "../../../shared/templates/portable/manifest.js";
import { portableTemplateOrigin } from "../../../shared/templates/portable/origin.js";
import type { PortableRegistryMutation } from "../portable/ports.js";
import { PortableRegistryError } from "../portable/errors.js";

type TemplateRow = Omit<InstalledPortableTemplate, "manifest" | "origin" | "enabled" | "active"> & {
  manifest: string;
  origin: string;
  enabled: number;
  active: number;
};
export type DraftRow = { revision: number; digest: string; removed: number };
export type RegistrySizes = { count: number; bytes: number };
export type TemplateVersion = Pick<InstalledPortableTemplate, "id" | "version" | "digest">;

export function portableTemplateRecord(row: TemplateRow): InstalledPortableTemplate {
  try {
    const manifest = validatePortableTemplateManifest(JSON.parse(row.manifest));
    if (manifest.id !== row.id || manifest.version !== row.version || !/^[a-f0-9]{64}$/.test(row.digest))
      throw new PortableRegistryError("unavailable");
    return {
      ...row,
      manifest,
      origin: portableTemplateOrigin(JSON.parse(row.origin)),
      enabled: row.enabled === 1,
      active: row.active === 1,
    };
  } catch {
    throw new PortableRegistryError("unavailable");
  }
}

export function portableInstallOperation(row: { request: string; receipt: string } | null) {
  return row ? { request: row.request, receipt: JSON.parse(row.receipt) as PortableInstallReceipt } : null;
}

/** The trusted dialect determines table names and upsert syntax. Commands supply only bound values. */
export function portableRegistryRecords(db: StorageQueries, dialect: "sqlite" | "mysql") {
  const prefix = dialect === "mysql" ? "panda_force_" : "";
  const versions = prefix + "portable_template_versions";
  const heads = prefix + "portable_template_heads";
  const drafts = prefix + "portable_template_drafts";
  const registry = prefix + "portable_template_registry";
  const operations = prefix + "portable_template_operations";
  const audit = prefix + "portable_template_audit";
  const select = `SELECT v.*,CASE WHEN h.version=v.version THEN 1 ELSE 0 END AS active FROM ${versions} v LEFT JOIN ${heads} h ON h.id=v.id`;
  const revision =
    dialect === "mysql"
      ? `SELECT COALESCE((SELECT revision FROM ${registry} WHERE id=1),0) revision`
      : `SELECT revision FROM ${registry} WHERE id=1`;
  const bump =
    dialect === "mysql"
      ? `INSERT INTO ${registry}(id,revision) VALUES(1,1) ON DUPLICATE KEY UPDATE revision=revision+1`
      : `UPDATE ${registry} SET revision=revision+1 WHERE id=1`;
  const head =
    dialect === "mysql"
      ? "ON DUPLICATE KEY UPDATE version=VALUES(version)"
      : "ON CONFLICT(id) DO UPDATE SET version=excluded.version";
  const bytes = dialect === "mysql" ? "OCTET_LENGTH(manifest)" : "length(CAST(manifest AS BLOB))";
  return {
    revision: () => db.query<{ revision: number }, []>(revision).get(),
    list: () => db.query<TemplateRow, []>(select + " ORDER BY v.id,v.version").all(),
    template: (id: string, version: string) =>
      db.query<TemplateRow, [string, string]>(select + " WHERE v.id=? AND v.version=?").get(id, version),
    operation: (actor: string, operationId: string) =>
      db
        .query<{ request: string; receipt: string }, [string, string]>(
          `SELECT request,receipt FROM ${operations} WHERE actor=? AND operationId=?`,
        )
        .get(actor, operationId),
    draft: (id: string, actor: string) =>
      db
        .query<DraftRow, [string, string]>(`SELECT revision,digest,removed FROM ${drafts} WHERE id=? AND owner=?`)
        .get(id, actor),
    sizes: () =>
      db.query<RegistrySizes, []>(`SELECT count(*) AS count,COALESCE(sum(${bytes}),0) AS bytes FROM ${versions}`).get(),
    digest: (id: string, version: string) =>
      db
        .query<{ digest: string }, [string, string]>(`SELECT digest FROM ${versions} WHERE id=? AND version=?`)
        .get(id, version),
    lineage: (id: string) =>
      db.query<{ count: number }, [string]>(`SELECT count(*) AS count FROM ${versions} WHERE id=?`).get(id),
    install: (
      version: TemplateVersion,
      metadata: string,
      origin: PortableTemplateOrigin,
      mutation: PortableRegistryMutation,
    ) =>
      db
        .query(`INSERT INTO ${versions} VALUES(?,?,?,?,?,1,?,?)`)
        .run(
          version.id,
          version.version,
          version.digest,
          metadata,
          JSON.stringify(origin),
          mutation.now,
          mutation.actor,
        ),
    record: (receipt: PortableInstallReceipt, mutation: PortableRegistryMutation) =>
      db
        .query(`INSERT INTO ${operations} VALUES(?,?,?,?,?)`)
        .run(mutation.actor, mutation.operationId, mutation.request, JSON.stringify(receipt), mutation.now),
    enable: (version: TemplateVersion, enabled: boolean) =>
      db
        .query(`UPDATE ${versions} SET enabled=? WHERE id=? AND version=?`)
        .run(enabled ? 1 : 0, version.id, version.version),
    dropHead: (version: TemplateVersion) =>
      db.query(`DELETE FROM ${heads} WHERE id=? AND version=?`).run(version.id, version.version),
    head: (version: TemplateVersion) =>
      db.query(`INSERT INTO ${heads} VALUES(?,?) ${head}`).run(version.id, version.version),
    bump: () => db.query(bump).run(),
    audit: (revision: number, action: string, version: TemplateVersion, actor: string, now: number) =>
      db
        .query(`INSERT INTO ${audit}(revision,action,id,version,digest,actor,createdAt) VALUES(?,?,?,?,?,?,?)`)
        .run(revision, action, version.id, version.version, version.digest, actor, now),
  };
}
