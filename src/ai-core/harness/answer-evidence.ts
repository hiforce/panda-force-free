import { unsafe } from "./control.js";
import type { createEvidencePrompt } from "../context/evidence.js";
export type AppendEvidence = ReturnType<typeof createEvidencePrompt<string | null, never>>["append"];
export function numberedEvidence(covered: readonly string[] | undefined) {
  const eligible: string[] = [];
  const handled = new Set(covered);
  function add(append: AppendEvidence, label: string, data: unknown, refs: string[], limit: number, usable: boolean) {
    if (!usable || !refs[0]?.startsWith("fact:")) return append(label, data, refs, limit);
    const id = refs[0];
    const index = eligible.indexOf(id);
    const tag = "E" + (index < 0 ? eligible.length + 1 : index + 1);
    const ok = append(label + " " + tag + (handled.has(id) ? " (covered)" : ""), data, refs, limit);
    if (ok && index < 0) eligible.push(id);
    return ok;
  }
  return { eligible, add };
}

// A read-only chat can echo ordinal metadata. It has no fact identity.
// Reject unknown values rather than quietly dropping an invalid E label.
function historyAlias(value: string, count: number | undefined) {
  return (
    count !== undefined &&
    Number.isInteger(count) &&
    count > 0 &&
    count <= 20 &&
    /^rank:[1-9][0-9]?$/.test(value) &&
    Number(value.slice(5)) <= count
  );
}

function labels(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 8 &&
    new Set(value).size === value.length &&
    value.every((label) => typeof label === "string")
  );
}

function echoedOnly(candidates: string[], used: string[], prior?: number) {
  if (candidates.length === 0) return true;
  if (prior === undefined) return false;
  return candidates.every((label) => used.includes(label) || historyAlias(label, prior));
}

// Bind against the FINAL request only, not the union of a turn's tool calls.
export function readUsed(line: string, eligible: readonly string[], prior?: number) {
  const row = JSON.parse(line);
  if (!Array.isArray(row?.candidates)) return null;
  // Legacy chat had no citation field. Discard its entire candidate array without extracting anything.
  if (!Object.hasOwn(row, "used")) return Object.keys(row).length === 1 ? [] : null;
  if (Object.keys(row).length !== 2 || !labels(row.candidates) || !labels(row.used)) return null;
  if (!echoedOnly(row.candidates, row.used, prior)) return null;
  return resolveSources(row.used, row.candidates.length > 0, eligible, prior);
}

function resolveSources(labels: string[], echoed: boolean, eligible: readonly string[], prior?: number) {
  const used = new Set<string>();
  for (const label of labels) {
    if (historyAlias(label, prior)) continue;
    if (!/^E[1-9][0-9]*$/.test(label)) return null;
    const source = eligible[Number(label.slice(1)) - 1];
    if (!source || used.has(source)) return null;
    used.add(source);
  }
  if (!used.size && (labels.length || echoed)) return null;
  return [...used];
}

type Passage = { body: unknown; refs: string[]; cite?: string; covered?: true };

// Share a single trusted boundary across a batch instead of repeating it per
// sentence. Only commit labels and sources after the whole batch fits.
export function documentPassages(
  append: AppendEvidence,
  facts: readonly { refs: string[]; body: unknown; conflict?: boolean }[],
  eligible: string[],
  covered: readonly string[] = [],
) {
  const seen = new Set(eligible);
  const items: Passage[] = [];
  for (const fact of facts) {
    const { refs, body } = fact;
    if (seen.has(refs[0]!) || unsafe(typeof body === "string" ? body : JSON.stringify(body))) continue;
    seen.add(refs[0]!);
    items.push({
      body,
      refs,
      cite: fact.conflict ? undefined : refs[0],
      covered: covered.includes(refs[0]!) || undefined,
    });
  }
  for (let i = 0; i < items.length; i += 8) write(items.slice(i, i + 8));
  function write(group: Passage[]) {
    const ids: string[] = [];
    const data = group.map(({ body, cite, covered }) => {
      if (cite) ids.push(cite);
      const label = cite ? "E" + (eligible.length + ids.length) : undefined;
      return { label, covered, body };
    });
    if (
      append(
        "Authorized passages",
        data,
        group.flatMap((p) => p.refs),
        8192,
      )
    ) {
      eligible.push(...ids);
    } else if (group.length > 1) {
      const split = Math.ceil(group.length / 2);
      write(group.slice(0, split));
      write(group.slice(split));
    }
  }
}
