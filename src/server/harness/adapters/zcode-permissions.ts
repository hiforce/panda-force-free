import { allowsNativeOutputWrite } from "../../engines/native-output-files.js";
import { HarnessError } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import { activeToolPermission } from "./active-tool-permission.js";
import type { ZCodeTurn } from "./zcode-turn-events.js";

/** Owns pending native permission requests and their fail-closed decisions. */
export class ZCodePermissions {
  private readonly approvals = new Map<string, { choices: Map<string, string>; finish(decision: string): void }>();

  async request(
    params: Record<string, unknown>,
    turn: ZCodeTurn,
    cwd: string,
    nativeOutput: boolean,
    isCurrent: () => boolean,
  ) {
    if (!isCurrent() || this.approvals.size >= 16) return { decision: "deny" };
    if (nativeOutput && params.toolName === "Write") {
      const once =
        Array.isArray(params.options) &&
        params.options.some((value) => {
          const option = record(value);
          return option.kind === "allow_once" && record(option.response).decision === "allow";
        });
      if (!once) return { decision: "deny" };
      return activeToolPermission(
        () => isCurrent() && !turn.terminalObserved,
        () => allowsNativeOutputWrite(cwd, record(params.input).file_path),
        (allowed) => ({ decision: allowed ? "allow" : "deny" }),
      );
    }
    const id = text(params.requestId),
      choices = new Map<string, string>();
    if (!id || this.approvals.has(id)) return { decision: "deny" };
    const options = (Array.isArray(params.options) ? params.options : []).flatMap((value) => {
      const option = record(value),
        optionId = text(option.optionId),
        decision = record(option.response).decision;
      if (decision !== "deny" && (decision !== "allow" || option.kind !== "allow_once")) return [];
      if (!optionId) return [];
      choices.set(optionId, decision);
      return [{ id: optionId, name: text(option.name), kind: decision === "allow" ? "allow_once" : "reject_once" }];
    });
    if (!options.length) return { decision: "deny" };
    const response = new Promise<string>((finish) => this.approvals.set(id, { choices, finish }));
    try {
      await turn.emit({ type: "permission", id, title: text(params.reason) || text(params.toolName), options });
      return { decision: await response };
    } finally {
      this.approvals.delete(id);
    }
  }

  respond(id: string, optionId: string | null) {
    const pending = this.approvals.get(id);
    if (!pending) throw new HarnessError("notFound", 404);
    const decision = optionId === null ? "deny" : pending.choices.get(optionId);
    if (!decision) throw new HarnessError("invalidInput");
    this.approvals.delete(id);
    pending.finish(decision);
  }
  denyAll() {
    for (const pending of this.approvals.values()) pending.finish("deny");
  }
}
