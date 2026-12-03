import { mysqlInteger } from "./mysql-model.js";
import type { MySQLRow } from "./mysql-transaction-session.js";

const documentIntegerColumns = [
  "version",
  "createdAt",
  "updatedAt",
  "revision",
  "importedRevision",
  "number",
  "size",
  "width",
  "height",
  "deletedAt",
  "position",
  "count",
  "bytes",
  "trashed",
];
const hiddenDocumentColumns = new Set(["pathHash", "sourceHash", "activePathHash", "activeLocale"]);

/** Document and review rows use the same physical storage conventions. */
export function mysqlDocumentRecordDecoder(additionalIntegerColumns: readonly string[] = []) {
  const integers = new Set([...documentIntegerColumns, ...additionalIntegerColumns]);
  return (row: MySQLRow): MySQLRow => {
    const result = { ...row };
    for (const key of Object.keys(result)) {
      if (hiddenDocumentColumns.has(key)) delete result[key];
      else if (result[key] !== null && integers.has(key)) result[key] = mysqlInteger(result[key]);
    }
    return result;
  };
}
