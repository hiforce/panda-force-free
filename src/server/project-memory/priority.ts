import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import type { MemoryOrganizationEntry } from "../../shared/project-memory/organization.js";
import type { RecordTransaction } from "../storage-records/contracts.js";
type MemoryReader = Pick<RecordTransaction, "list">;
import type { RecordedMemoryTurn } from "./backfill.js";
import {
  entryId,
  entryVersion,
  recallKind,
  type MemoryEvidence,
  type MemoryJob,
  type MemoryReceipt,
} from "./records.js";
import { decode } from "./storage/values.js";

const day = 86_400_000;
// Bound the freshness bonus so that an old exact match remains retrievable.
export function memoryPriority(entry: Pick<MemoryEntry, "recordedAt" | "confirmations">, now: number) {
  if (entry.recordedAt === undefined) return 0;
  const age = Math.max(0, now - entry.recordedAt) / day;
  return (0.08 + Math.min(3, entry.confirmations ?? 0) * 0.04) * Math.pow(0.5, age / 90);
}

export function prioritized(entries: MemoryEntry[], now: number, ranks?: ReadonlyMap<string, number>) {
  const weight = (entry: MemoryEntry) => ranks?.get(entry.id) ?? memoryPriority(entry, now);
  return entries.sort((a, b) => weight(b) - weight(a));
}

export function applyConfirmations(groups: Map<string, MemoryEvidence[]>, signals: MemoryEvidence[]) {
  for (const signal of signals) {
    const group = groups.get(entryId(signal.key, signal.scope));
    const original = group?.[0];
    if (
      !original ||
      !group ||
      original.recordedAt > signal.recordedAt ||
      entryVersion(entryId(signal.key, signal.scope), original.value) !== signal.reinforces
    )
      continue;
    group[0] = {
      ...original,
      confirmedAt: Math.max(original.confirmedAt ?? 0, signal.recordedAt),
      confirmations: (original.confirmations ?? 0) + 1,
    };
  }
}

const confirmation =
  /^(?:对的?|沒錯|没错|正确|正確|确认|確認|是的|就是这样|这条很重要|请记住这一点|correct|yes,? that['’]s right|please remember this)[。.!！\s]*$/iu;
const emphasis =
  /确认|確認|正确|正確|很重要|务必记住|請記住|请记住|\b(?:confirmed|correct|important|remember this)\b/iu;

export async function confirmedTurns(
  reader: MemoryReader,
  items: Iterable<{ job: MemoryJob; user: string }>,
  entries: MemoryOrganizationEntry[],
): Promise<RecordedMemoryTurn[]> {
  const result: RecordedMemoryTurn[] = [];
  for (const { job, user } of items) {
    if (
      user.length > 160 ||
      /[?？]|不对|不對|不正确|并非|不是|取消|改为|不要|不再|错误|\b(?:not|wrong|instead|incorrect)\b/iu.test(user)
    )
      continue;
    const plain = confirmation.test(user.trim());
    if (!plain && !emphasis.test(user)) continue;
    const received = await reader.list(recallKind, job.conversationId, { limit: 1, updatedThrough: job.createdAt - 1 });
    const row = received[0];
    const receipt = decode<MemoryReceipt>(row ?? null);
    const recent =
      !!row &&
      row.updatedAt <= job.createdAt &&
      job.createdAt - row.updatedAt <= 30 * 60_000 &&
      receipt?.status === "sent";
    const matches = entries.filter((entry) => {
      if (!entry.version || !entry.value || entry.event || (entry.recordedAt ?? 0) > job.createdAt) return false;
      const named = entry.title && entry.title.length >= 2 && user.includes(entry.title);
      if (!plain) return named || (entry.value.length >= 4 && user.includes(entry.value));
      return (
        recent &&
        receipt.references.length === 1 &&
        receipt.references.some(
          (ref) =>
            !ref.team && !ref.material && ref.id === entryId(entry.key, entry.scope) && ref.version === entry.version,
        )
      );
    });
    const entry = matches[0];
    if (matches.length !== 1 || !entry?.version) continue;
    result.push({
      job,
      expected: { id: entryId(entry.key, entry.scope), version: entry.version },
      claims: [
        {
          key: entry.key,
          scope: entry.scope,
          value: "",
          replaces: false,
          reinforces: entry.version,
          sourceQuote: user,
        },
      ],
    });
  }
  return result;
}
