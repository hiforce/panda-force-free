import { isRecord } from "../../../shared/records.js";
import {
  networkModes,
  stopScopes,
  type AccessRules,
  type StopTarget,
  type ControlCommand,
} from "../../../shared/security-center.js";
import { validNetworks } from "./network.js";

export class ControlFailure extends Error {
  constructor(
    readonly code: "invalid" | "conflict" | "denied" | "recovery" | "paused" | "budget" | "unavailable",
    readonly status: number,
  ) {
    super(code);
  }
}
function invalid(): never {
  throw new ControlFailure("invalid", 400);
}
function exact(value: unknown, keys: string[]) {
  if (!isRecord(value) || Object.keys(value).length !== keys.length || keys.some((k) => !Object.hasOwn(value, k)))
    return invalid();
  return value;
}
export function accessRules(value: unknown): AccessRules {
  const { network, ranges, maintenance, invitedOnly } = exact(value, [
    "network",
    "ranges",
    "maintenance",
    "invitedOnly",
  ]);
  const mode = networkModes.find((m) => m === network);
  if (
    !mode ||
    !Array.isArray(ranges) ||
    ranges.length > 32 ||
    !ranges.every((s): s is string => typeof s === "string" && s.length <= 64) ||
    !validNetworks(ranges) ||
    (mode === "allowlist") !== !!ranges.length ||
    typeof maintenance !== "boolean" ||
    typeof invitedOnly !== "boolean"
  )
    return invalid();
  return { network: mode, ranges, maintenance, invitedOnly };
}
function identifier(input: unknown): string {
  if (typeof input !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/u.test(input)) return invalid();
  return input;
}
export function targetOf(input: unknown): StopTarget {
  const value = exact(input, ["scope", "id"]);
  const scope = stopScopes.find((s) => s === value.scope);
  if (!scope || (scope === "global" && value.id !== "all")) return invalid();
  return { scope, id: identifier(value.id) };
}
export function commandOf(input: unknown): ControlCommand {
  if (!isRecord(input)) return invalid();
  const { action } = input;
  if (action === "trial" || action === "preview")
    return { action, access: accessRules(exact(input, ["action", "access"]).access) };
  if (action === "confirm" || action === "rollback" || action === "issue") {
    exact(input, ["action"]);
    return { action };
  }
  if (action === "pause" || action === "resume")
    return { action, target: targetOf(exact(input, ["action", "target"]).target) };
  if (action === "assign") {
    const { source, account, limit } = exact(input, ["action", "source", "account", "limit"]);
    if (limit !== "unknown" && limit !== "alerts" && limit !== "provider") return invalid();
    if (typeof account !== "string" || account.length > 64 || /[A-Za-z0-9_-]{32,}/.test(account)) return invalid();
    return { action, source: identifier(source), account: identifier(account), limit };
  }
  return invalid();
}
