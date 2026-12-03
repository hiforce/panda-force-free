import type { PackagePermission, PluginManifest } from "../../../shared/plugins/contracts.js";
import type { StorageQueries } from "../../../shared/storage/queries.js";
import type { InstalledPlugin, PluginAuditEvent, PluginMutation } from "../ports.js";

export type PluginVersionRow = Omit<InstalledPlugin, "manifest" | "enabled" | "active" | "exports" | "grants"> & {
  manifest: string;
  grants: string;
  enabled: number;
  active: number;
};

type AuditRow = Omit<PluginAuditEvent, "permissions" | "exports"> & { permissions: string; exports: string };

export function readPluginVersion(row: PluginVersionRow): Omit<InstalledPlugin, "exports"> {
  return {
    ...row,
    manifest: JSON.parse(row.manifest),
    grants: JSON.parse(row.grants),
    enabled: row.enabled === 1,
    active: row.active === 1,
  };
}

export function pluginAuditEvents(rows: AuditRow[], after?: number): PluginAuditEvent[] {
  const events = rows.map((row) => ({
    ...row,
    permissions: JSON.parse(row.permissions),
    exports: JSON.parse(row.exports),
  }));
  return after === undefined ? events.reverse() : events;
}

/** Table names and upsert syntax follow the native adapter. Request data uses bound values. */
export function pluginRegistryRecords(db: StorageQueries, dialect: "sqlite" | "mysql") {
  const prefix = dialect === "mysql" ? "panda_force_" : "";
  const versions = prefix + "plugin_versions";
  const heads = prefix + "plugin_heads";
  const registry = prefix + "plugin_registry";
  const audit = prefix + "plugin_audit";
  const select =
    "SELECT v.*, CASE WHEN h.version=v.version THEN 1 ELSE 0 END AS active" +
    " FROM " +
    versions +
    " v LEFT JOIN " +
    heads +
    " h ON h.id=v.id";
  const revision =
    dialect === "mysql"
      ? "SELECT COALESCE((SELECT revision FROM " + registry + " WHERE id=1),0) revision"
      : "SELECT revision FROM " + registry + " WHERE id=1";
  const bump =
    dialect === "mysql"
      ? "INSERT INTO " + registry + "(id,revision) VALUES(1,1) ON DUPLICATE KEY UPDATE revision=revision+1"
      : "UPDATE " + registry + " SET revision=revision+1 WHERE id=1";
  const upsert =
    dialect === "mysql"
      ? "ON DUPLICATE KEY UPDATE version=VALUES(version)"
      : "ON CONFLICT(id) DO UPDATE SET version=excluded.version";

  return {
    revision: () => db.query<{ revision: number }, []>(revision).get(),
    list: () => db.query<PluginVersionRow, []>(select + " ORDER BY v.id,v.version").all(),
    get: (id: string, version: string) =>
      db.query<PluginVersionRow, [string, string]>(select + " WHERE v.id=? AND v.version=?").get(id, version),
    digest: (id: string, version: string) =>
      db
        .query<{ digest: string }, [string, string]>("SELECT digest FROM " + versions + " WHERE id=? AND version=?")
        .get(id, version),
    install: (
      manifest: PluginManifest,
      digest: string,
      grants: readonly PackagePermission[],
      mutation: PluginMutation,
    ) =>
      db
        .query(
          "INSERT INTO " +
            versions +
            " (id,version,digest,manifest,installedAt,installedBy,enabled,grants) VALUES (?,?,?,?,?,?,1,?)",
        )
        .run(
          manifest.id,
          manifest.version,
          digest,
          JSON.stringify(manifest),
          mutation.now,
          mutation.actor,
          JSON.stringify(grants),
        ),
    grants: (id: string, version: string, grants: readonly PackagePermission[]) =>
      db
        .query("UPDATE " + versions + " SET grants=? WHERE id=? AND version=?")
        .run(JSON.stringify(grants), id, version),
    enable: (id: string, version: string, enabled: boolean) =>
      db.query("UPDATE " + versions + " SET enabled=? WHERE id=? AND version=?").run(enabled ? 1 : 0, id, version),
    activate: (id: string, version: string) =>
      db.query("INSERT INTO " + heads + " VALUES (?,?) " + upsert).run(id, version),
    deactivate: (id: string, version: string) =>
      db.query("DELETE FROM " + heads + " WHERE id=? AND version=?").run(id, version),
    bump: () => db.query(bump).run(),
    record: (revision: number, action: PluginAuditEvent["action"], value: InstalledPlugin, mutation: PluginMutation) =>
      db
        .query(
          "INSERT INTO " +
            audit +
            " (revision,action,id,version,digest,actor,permissions,createdAt,exports) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .run(
          revision,
          action,
          value.id,
          value.version,
          value.digest,
          mutation.actor,
          JSON.stringify(value.grants),
          mutation.now,
          JSON.stringify(value.exports),
        ),
    audit: (after: number | undefined, limit: number) =>
      db
        .query<AuditRow, [number, number]>(
          "SELECT * FROM " +
            audit +
            " WHERE sequence>? ORDER BY sequence " +
            (after === undefined ? "DESC" : "ASC") +
            " LIMIT ?",
        )
        .all(after ?? 0, limit),
  };
}
