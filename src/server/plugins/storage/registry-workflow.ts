import type { PackagePermission, PluginManifest } from "../../../shared/plugins/contracts.js";
import { pluginExportPermissions, samePluginExport, type PluginExportRef } from "../../../shared/plugins/exports.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { PluginRegistryError } from "../errors.js";
import type { InstalledPlugin, PluginAuditEvent, PluginMutation } from "../ports.js";
import {
  readPluginVersion,
  pluginAuditEvents,
  type pluginRegistryRecords,
  type PluginVersionRow,
} from "./registry-records.js";

interface RegistryExports {
  list(id: string, version: string): StorageValue<InstalledPlugin["exports"]>;
  add(id: string, version: string, entry: PluginExportRef): StorageValue<void>;
  activate(id: string, version: string, entry: PluginExportRef): StorageValue<void>;
  activateAll(id: string, version: string): StorageValue<void>;
  deactivateAll(id: string, version: string): StorageValue<void>;
  setEnabled(id: string, version: string, entry: PluginExportRef, value: boolean): StorageValue<void>;
}

type Install = {
  manifest: PluginManifest;
  digest: string;
  grants: readonly PackagePermission[];
  selected: readonly PluginExportRef[];
  mutation: PluginMutation;
};

/** Package and export transitions share one revision, audit trail and native write transaction. */
export class PluginRegistryWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;

  constructor(
    mode: M,
    private readonly rows: ReturnType<typeof pluginRegistryRecords>,
    private readonly exports: RegistryExports,
    transaction: {
      snapshot: StorageTransaction<M>["transaction"];
      write: StorageTransaction<M>["transaction"];
    },
  ) {
    this.reads = new StorageSession(mode, { transaction: transaction.snapshot }, "plugin registry snapshot");
    this.writes = new StorageSession(mode, { transaction: transaction.write }, "plugin registry mutation");
  }

  private revision() {
    return this.reads.step(this.rows.revision(), (row) => row!.revision);
  }

  private installed(row: PluginVersionRow) {
    const version = readPluginVersion(row);
    return this.reads.step(this.exports.list(row.id, row.version), (exports) => ({ ...version, exports }));
  }

  private current(id: string, version: string) {
    return this.reads.step(this.rows.get(id, version), (row) => {
      if (!row) throw new PluginRegistryError("packageNotInstalled");
      return this.installed(row);
    });
  }

  snapshot() {
    return this.reads.transaction(() =>
      this.reads.step(this.revision(), (revision) =>
        this.reads.step(this.rows.list(), (rows) =>
          this.reads.step(
            this.reads.map(rows, (row) => this.installed(row)),
            (packages) => ({ revision, packages }),
          ),
        ),
      ),
    );
  }

  get(id: string, version: string) {
    return this.reads.transaction(() => this.current(id, version));
  }

  private mutate(mutation: PluginMutation, apply: () => StorageValue<InstalledPlugin>) {
    return this.writes.transaction(() =>
      this.writes.step(this.revision(), (revision) => {
        if (revision !== mutation.expectedRevision) throw new PluginRegistryError("registryConflict");
        return apply();
      }),
    );
  }

  install(
    manifest: PluginManifest,
    digest: string,
    selected: readonly PluginExportRef[],
    grants: readonly PackagePermission[],
    mutation: PluginMutation,
  ) {
    const install = { manifest, digest, selected, grants, mutation };
    return this.mutate(mutation, () =>
      this.writes.step(this.rows.digest(manifest.id, manifest.version), (prior) => {
        if (!prior) return this.installVersion(install);
        if (prior.digest !== digest) throw new PluginRegistryError("immutableVersion");
        return this.addMissingExports(install);
      }),
    );
  }

  private installVersion({ manifest, digest, selected, grants, mutation }: Install) {
    const { id, version } = manifest;
    return this.writes.step(this.rows.install(manifest, digest, grants, mutation), () =>
      this.writes.step(
        this.writes.sequence(selected, (entry) => this.exports.add(id, version, entry)),
        () =>
          this.writes.step(this.exports.activateAll(id, version), () =>
            this.writes.step(this.rows.activate(id, version), () =>
              this.recordThenRead("install", id, version, mutation),
            ),
          ),
      ),
    );
  }

  private addMissingExports({ manifest, selected, grants, mutation }: Install) {
    const { id, version } = manifest;
    return this.writes.step(this.current(id, version), (current) => {
      const additions = selected.filter((entry) => !current.exports.some((item) => samePluginExport(item, entry)));
      if (!additions.length) return current;
      const combined = [...new Set([...current.grants, ...grants])].sort();
      return this.writes.step(this.rows.grants(id, version, combined), () =>
        this.writes.step(
          this.writes.sequence(additions, (entry) =>
            this.writes.step(this.exports.add(id, version, entry), () =>
              current.enabled ? this.exports.activate(id, version, entry) : undefined,
            ),
          ),
          () =>
            this.writes.step(this.current(id, version), (installed) =>
              this.writes.step(this.record("install", installed, mutation), () => installed),
            ),
        ),
      );
    });
  }

  activate(id: string, version: string, mutation: PluginMutation) {
    return this.mutate(mutation, () =>
      this.writes.step(this.current(id, version), (value) => {
        if (!value.enabled) throw new PluginRegistryError("packageDisabled");
        if (value.active && !value.exports.some((entry) => entry.enabled && !entry.active)) return value;
        return this.writes.step(this.rows.activate(id, version), () =>
          this.writes.step(this.exports.activateAll(id, version), () =>
            this.recordThenRead("activate", id, version, mutation),
          ),
        );
      }),
    );
  }

  setEnabled(id: string, version: string, enabled: boolean, mutation: PluginMutation) {
    return this.mutate(mutation, () =>
      this.writes.step(this.current(id, version), (value) => {
        if (value.enabled === enabled) return value;
        return this.writes.step(this.rows.enable(id, version, enabled), () =>
          this.writes.step(enabled ? undefined : this.disableHeads(id, version), () =>
            this.recordThenRead(enabled ? "enable" : "disable", id, version, mutation),
          ),
        );
      }),
    );
  }

  private disableHeads(id: string, version: string) {
    // Removing only this version's heads never activates another executable.
    return this.writes.step(this.rows.deactivate(id, version), () => this.exports.deactivateAll(id, version));
  }

  setExportEnabled(id: string, version: string, entry: PluginExportRef, enabled: boolean, mutation: PluginMutation) {
    return this.changeExport(id, version, entry, mutation, (current) =>
      current.enabled === enabled ? null : () => this.exports.setEnabled(id, version, entry, enabled),
    );
  }

  activateExport(id: string, version: string, entry: PluginExportRef, mutation: PluginMutation) {
    return this.changeExport(id, version, entry, mutation, (current, value) => {
      if (!value.enabled || !current.enabled) throw new PluginRegistryError("packageDisabled");
      return current.active ? null : () => this.exports.activate(id, version, entry);
    });
  }

  private changeExport(
    id: string,
    version: string,
    entry: PluginExportRef,
    mutation: PluginMutation,
    decide: (current: InstalledPlugin["exports"][number], value: InstalledPlugin) => (() => StorageValue<void>) | null,
  ) {
    return this.mutate(mutation, () =>
      this.writes.step(this.current(id, version), (value) => {
        const current = value.exports.find((item) => samePluginExport(item, entry));
        if (!current) throw new PluginRegistryError("exportUnavailable");
        if (pluginExportPermissions(value.manifest, [entry]).some((permission) => !value.grants.includes(permission)))
          throw new PluginRegistryError("approvalRequired");
        const change = decide(current, value);
        return change ? this.writes.step(change(), () => this.recordThenRead("exports", id, version, mutation)) : value;
      }),
    );
  }

  audit(after?: number, limit = 100) {
    return this.reads.transaction(() => {
      if (
        (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 500
      )
        throw new PluginRegistryError("reviewChanged");
      return this.reads.step(this.rows.audit(after, limit), (rows) => pluginAuditEvents(rows, after));
    });
  }

  private recordThenRead(action: PluginAuditEvent["action"], id: string, version: string, mutation: PluginMutation) {
    return this.writes.step(this.current(id, version), (value) =>
      this.writes.step(this.record(action, value, mutation), () => this.current(id, version)),
    );
  }

  private record(action: PluginAuditEvent["action"], value: InstalledPlugin, mutation: PluginMutation) {
    return this.writes.step(this.rows.bump(), () =>
      this.writes.step(this.revision(), (revision) => this.rows.record(revision, action, value, mutation)),
    );
  }
}
