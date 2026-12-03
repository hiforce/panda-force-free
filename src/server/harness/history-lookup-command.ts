import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Select the history reader shipped alongside the server when running a compiled release. */
export function harnessHistoryLookupCommand(): readonly string[] {
  const source = join(import.meta.dir, "history-cli.ts");
  return [
    process.execPath,
    existsSync(source) ? source : join(dirname(process.argv[1] || process.execPath), "harness-history.js"),
  ];
}
