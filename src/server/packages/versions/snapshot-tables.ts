import type { VersionNamespace } from "./contracts.js";
import { versionNamespace } from "./namespace.js";

const tables = [
  {
    suffix: "audit",
    columns: ["sequence", "actor", "revision", "action", "id", "version", "digest", "createdAt"],
    keys: ["sequence"],
    numericColumns: ["sequence", "revision", "createdAt"],
  },
  { suffix: "heads", columns: ["actor", "id", "version"], keys: ["actor", "id"], numericColumns: [] },
  {
    suffix: "operations",
    columns: [
      "actor",
      "operationId",
      "signature",
      "state",
      "expectedRevision",
      "descriptor",
      "digest",
      "settingsDigest",
      "receipt",
      "cleaned",
      "createdAt",
    ],
    keys: ["actor", "operationId"],
    numericColumns: ["expectedRevision", "cleaned", "createdAt"],
  },
  { suffix: "owners", columns: ["actor", "revision"], keys: ["actor"], numericColumns: ["revision"] },
  {
    suffix: "versions",
    columns: ["actor", "id", "version", "digest", "descriptor", "sourceId", "enabled", "installedAt"],
    keys: ["actor", "id", "version"],
    numericColumns: ["enabled", "installedAt"],
  },
] as const;

/** Defines the row and checksum contract shared by native installed-package version ledgers. */
export function versionRegistrySnapshotTables(namespace: VersionNamespace) {
  const prefix = versionNamespace(namespace);
  return tables.map(({ suffix, columns, keys, numericColumns }) => {
    const source = prefix + "_" + suffix;
    return {
      source,
      target: "panda_force_" + source,
      columns,
      sourceKeys: keys,
      targetKeys: keys,
      numericColumns,
      project<Value>(row: Record<string, Value>) {
        return columns.map((column) => row[column]!);
      },
    };
  });
}
