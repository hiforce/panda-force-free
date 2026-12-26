import type { DataView } from "../../shared/data-view.js";
import type { EngineTurn } from "../../shared/engine/types.js";
type Turn = DataView<EngineTurn>;

/** History and live RPC snapshots are JSON data. Reused subtrees need no traversal. */
export function equalSnapshot(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left))
    return (
      Array.isArray(right) && left.length === right.length && left.every((item, i) => equalSnapshot(item, right[i]))
    );
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equalSnapshot(Reflect.get(left, key), Reflect.get(right, key)))
  );
}

export function changedTurns(previous: readonly Turn[], current: readonly Turn[]) {
  if (previous === current) return [];
  const byId = new Map(previous.map((turn) => [turn.id, turn]));
  return current.filter((turn) => !equalSnapshot(byId.get(turn.id), turn));
}
