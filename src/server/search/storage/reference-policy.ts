import { decodeSearchIndex } from "../descriptor.js";
import type { IndexReference } from "../ports.js";
import type { IndexResourceAllocation } from "../resources/contracts.js";
import { validResourceAllocation } from "../resources/validation.js";

export const uncertainReferenceKey = "unverified-index-references";
export const referenceFloorKey = "index-reference-orphan-floor";
export const maximumSearchReferenceScopes = 256;
const maximumTimestamp = 8_640_000_000_000_000;

export interface ReferenceBarrierRow {
  id: string;
  value: unknown;
}

/** Presence protects even a damaged legacy marker. An unreadable grace floor cannot authorize cleanup. */
export function decodeReferenceBarrier(rows: readonly ReferenceBarrierRow[]) {
  const saved = rows.find((row) => row.id === referenceFloorKey);
  let floor = -1;
  if (saved) {
    const raw = saved.value;
    floor = typeof raw === "string" && /^(?:0|[1-9][0-9]{0,15})$/.test(raw) ? Number(raw) : Infinity;
    if (!Number.isSafeInteger(floor) || floor < 0 || floor > maximumTimestamp) floor = Infinity;
  }
  return { floor, uncertain: rows.some((row) => row.id === uncertainReferenceKey) || !Number.isFinite(floor) };
}

export interface ActiveSearchReferenceRow {
  key: string;
  active: string;
  source: string;
}

interface DecodedReference {
  active: string;
  source: string;
  name: string | null;
  valid: boolean;
}

const decodedReferences = new WeakMap<object, Map<string, DecodedReference>>();

/** Invalid descriptors protect every allocation until a complete reconciliation establishes current references. */
export function referencesAllocation(context: object, rows: readonly ActiveSearchReferenceRow[], name: string) {
  if (rows.length > maximumSearchReferenceScopes) return true;
  let cache = decodedReferences.get(context);
  if (!cache) {
    cache = new Map();
    decodedReferences.set(context, cache);
  }
  return rows.some((row) => {
    let entry = cache.get(row.key);
    if (!entry || entry.active !== row.active || entry.source !== row.source) {
      const active = decodeSearchIndex(row.active, row.source);
      entry = { active: row.active, source: row.source, name: active?.vector?.name ?? null, valid: Boolean(active) };
      cache.set(row.key, entry);
      while (cache.size > maximumSearchReferenceScopes) cache.delete(cache.keys().next().value!);
    }
    return !entry.valid || entry.name === name;
  });
}

function referenceIdentity(reference: IndexReference) {
  const { integrity } = reference;
  return JSON.stringify([
    reference.name,
    reference.provider,
    integrity?.schema,
    integrity?.format,
    integrity?.digest,
    integrity?.count,
    integrity?.recipe,
    integrity?.pageSize,
    integrity?.checkpoint,
  ]);
}

export function allowsResourceActivation(rows: readonly IndexResourceAllocation[], reference: IndexReference) {
  return rows.every(
    (row) =>
      validResourceAllocation(row) &&
      row.state === "ready" &&
      row.reference !== null &&
      referenceIdentity(JSON.parse(row.reference)) === referenceIdentity(reference),
  );
}

export function validActiveSearchReference(row: { active: string | null; source: string }) {
  return row.active === null || Boolean(decodeSearchIndex(row.active, row.source));
}

export function reconciledSearchReferenceFloor(floor: number, time: number) {
  if (!Number.isSafeInteger(time) || time < 0 || time > maximumTimestamp) return null;
  return Math.max(Number.isFinite(floor) ? floor : -1, time);
}
