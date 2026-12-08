import type { HarnessConnectionSource, HarnessKind, HarnessProtocol } from "../../shared/harness/contracts.js";
import { systemPluginCatalog } from "./system-catalog.js";
import { HarnessError } from "../../shared/harness/contracts.js";

const protocols: Record<HarnessKind, HarnessProtocol> = {
  codex: "codex-app-server/model-list",
  "grok-build": "acp/1",
  zcode: "zcode-app-server/session-workspace",
  antigravity: "acp/1",
  "claude-code": "acp/1",
  "minimax-code": "acp/1",
  "qwen-code": "acp/1",
};
export function installedHarnessType(kind: unknown, source?: HarnessConnectionSource) {
  if (typeof kind !== "string" || !Object.hasOwn(protocols, kind)) throw new HarnessError("invalidInput");
  const type = kind as HarnessKind;
  const plugin = systemPluginCatalog().require("harness", type);
  const { name, protocol, sources, modelConnectorProtocol } = plugin.data;
  if (
    plugin.adapterId !== type ||
    typeof name !== "string" ||
    !name ||
    name.length > 80 ||
    protocol !== protocols[type] ||
    (modelConnectorProtocol !== undefined &&
      !(
        (type === "codex" && modelConnectorProtocol === "responses") ||
        (type === "qwen-code" && modelConnectorProtocol === "chat-completions")
      )) ||
    !Array.isArray(sources) ||
    !sources.length ||
    sources.some((item) => !["host", "process", "remote"].includes(item)) ||
    new Set(sources).size !== sources.length ||
    (source && !sources.includes(source))
  )
    throw new HarnessError("invalidInput");
  return {
    kind: type,
    name,
    protocol,
    sources: sources as readonly HarnessConnectionSource[],
    revision: plugin.revision,
    modelConnectorProtocol: modelConnectorProtocol as "responses" | "chat-completions" | undefined,
  };
}
export function installedHarnessTypes() {
  return systemPluginCatalog()
    .list("harness")
    .map((entry) => installedHarnessType(entry.typeId));
}
