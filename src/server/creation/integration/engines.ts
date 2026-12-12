import { isAbsolute } from "node:path";
import type { CodexConnection, CodexTransportFactory } from "../../engines/codex-transport.js";
import type { CreationEngines } from "../runtime/contracts.js";
import { CreationError } from "../contracts.js";
import { isolatedApplicationEngines } from "../../engines/application-tools/factory.js";
import { creationCliEngine } from "../../harness/application-cli.js";

/** The application selects scratch or a verified conversation directory; model text never selects a workspace or process. */
export function creationEngines(
  options: {
    connection: CodexConnection;
    scratchRoot: string;
    workspaceRoot?: string;
    version: string;
    engineId: string;
    runtimes?: import("../../engines/application-tools/runtime-port.js").ApplicationRuntimePort;
  },
  factory?: CodexTransportFactory,
): CreationEngines {
  if (!isAbsolute(options.scratchRoot)) throw new CreationError("invalidInput");
  const engines = isolatedApplicationEngines({ ...options, purpose: "creation" }, factory);
  return {
    select(profile, owner) {
      if (profile.runtimeId && owner && options.runtimes) return creationCliEngine(engines.select(profile, owner));
      if (profile.engineId !== "codex" || options.engineId !== "codex") throw new CreationError("unavailable");
      return creationCliEngine(engines.select(profile, owner));
    },
  };
}
