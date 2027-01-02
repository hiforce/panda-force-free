/** A closed graph: authorization and settlement remain mandatory host ports.
 * Each option can only narrow a registered capability. No text or executable nodes.
 */
export const turnProtocol = Object.freeze({ controlUnits: 2048, markerUnits: 128, maxLookups: 2 });
export interface DialoguePlan {
  version: 1 | 2;
  history: number;
  lookups: number;
  expansion: "members" | "standard";
  expression: boolean;
}
export const defaultDialoguePlan: Readonly<DialoguePlan> = Object.freeze({
  version: 1,
  history: 3,
  lookups: turnProtocol.maxLookups,
  expansion: "members",
  expression: true,
});
function count(value: unknown, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) throw Error("invalidPlan");
  return value;
}
export function lookupLimit(value: number | undefined) {
  return value === undefined ? turnProtocol.maxLookups : count(value, turnProtocol.maxLookups);
}
export function compilePlan(input: unknown): Readonly<DialoguePlan> {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).sort().join(",") !== "expansion,expression,history,lookups,version"
  )
    throw Error("invalidPlan");
  const { version, history, lookups, expansion, expression } = input as DialoguePlan;
  if (
    (version !== 1 && version !== 2) ||
    typeof expression !== "boolean" ||
    !["members", "standard"].includes(expansion)
  )
    throw Error("invalidPlan");
  if (expansion === "members" && (!history || !lookups)) throw Error("unreachableExpansion");
  return Object.freeze({
    version,
    history: count(history, version === 1 ? 3 : 20),
    lookups: count(lookups, turnProtocol.maxLookups),
    expansion,
    expression,
  });
}
