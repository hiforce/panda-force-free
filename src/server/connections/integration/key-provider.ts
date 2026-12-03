import { isAbsolute, join } from "node:path";
import { initializableCredentialKey } from "../../security/crypto/file-key.js";

/** Missing keys may be initialized only before any encrypted credential exists. */
export function connectionKey(stateRoot: string, store: { count(): number }, env: NodeJS.ProcessEnv = process.env) {
  const path = env.PANDA_FORCE_CONNECTION_KEY_FILE || join(stateRoot, "config", "connection-key");
  if (!isAbsolute(path)) throw new Error("PANDA_FORCE_CONNECTION_KEY_FILE must be an absolute path");
  return { path, provider: initializableCredentialKey(path, () => store.count()) };
}
