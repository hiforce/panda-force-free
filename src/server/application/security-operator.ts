import { resetInstallation } from "../auth/protection/state.js";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { readApplicationDatabaseConfig } from "../database/config.js";
import { connectMySQL } from "../database/provider.js";
import { MySQLHarnessMetadata } from "../harness/storage/mysql.js";
import { SQLiteHarnessMetadata } from "../harness/storage/sqlite.js";
import { SecurityPolicy } from "../security/control/policy.js";

/** Local operator only. Never creates a missing state database or accepts a recovery code on the command line. */
export async function operatorPolicy(root: string, action: string, readCode: () => Promise<string>) {
  if (!isAbsolute(root) || !["recover-login", "recover", "pause", "status"].includes(action)) throw Error();
  const config = await readApplicationDatabaseConfig(root);
  const path = join(root, "data", "harness.sqlite");
  const pool = config.driver === "mysql" ? await connectMySQL(config) : null;
  if (!pool && !(await stat(path)).isFile()) throw Error();
  const store = pool ? new MySQLHarnessMetadata(pool) : new SQLiteHarnessMetadata(path);
  try {
    const policy = new SecurityPolicy(store);
    const { revision } = await policy.snapshot();
    if (action === "recover-login") await policy.offlineRecovery((await readCode()).trim(), resetInstallation);
    if (action === "recover") await policy.offlineRecovery((await readCode()).trim());
    if (action === "pause")
      await policy.change(
        revision,
        { action: "pause", target: { scope: "global", id: "all" } },
        { session: "", actor: "operator", address: "" },
      );
    const current = await policy.snapshot();
    return {
      revision: current.revision,
      maintenance: current.access.maintenance,
      paused: current.paused.some((t) => t.scope === "global"),
      recoveryReady: current.recoveryReady,
    };
  } finally {
    await store.close();
    await pool?.close();
  }
}
if (import.meta.main) {
  try {
    const [root, action, ...extra] = process.argv.slice(2);
    if (!root || !action || extra.length || (action.startsWith("recover") && process.stdin.isTTY)) throw Error();
    console.log(JSON.stringify(await operatorPolicy(root, action, () => Bun.stdin.text())));
  } catch {
    console.error("Security operation failed. Verify the state root, database selection and input.");
    process.exitCode = 1;
  }
}
