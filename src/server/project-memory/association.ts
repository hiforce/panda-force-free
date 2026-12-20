import type { MemoryOrganizationEntry } from "../../shared/project-memory/organization.js";
import type { MemoryAnnotations, MemoryEntry } from "../../shared/project-memory/contracts.js";
import { memorySearchAnalyzer, memorySearchDocuments } from "./search-documents.js";
import { memoryPriority } from "./priority.js";
import { visibleHarnessText } from "../../shared/harness/text.js";

export const memoryKinds = ["fact", "preference", "decision", "event"] as const;

export function expressedAffect(text: string): NonNullable<MemoryAnnotations["affect"]> {
  const positive =
    /(?<![不沒没])(?:很喜[歡欢]|很[開开]心|很放[鬆松]|[愉愈]快|美好|喜[悅悦])|\b(?:i loved|i enjoyed|i was happy|wonderful|joyful)\b/iu.test(
      text,
    );
  const negative =
    /痛苦|[難难][過过]|[傷伤]心|很[難难][受熬]|\b(?:painful|heartbroken|distressing|i felt terrible)\b/iu.test(text);
  return { positive: positive ? 60 : 0, negative: negative ? 70 : 0 };
}

export const prefersPositiveRecall = (prompt: string) =>
  /^(?:(?:(?:[現现]在|目前|而家)?[你妳](?:[現现]在|目前|而家)?[對对]我(?:有?(?:多少|幾多)(?:了解|瞭解)|(?:了解|瞭解)(?:多少|幾多)))|(?:最近|近期)(?:有)?(?:什[麼么]|哪些)(?:值得回[顧顾]|美好的|回[憶忆])|(?:what|how much) do you (?:remember|know) about me|any (?:updates|recent memories)|what should i look back on)[\p{P}\s]*$/iu.test(
    visibleHarnessText(prompt).normalize("NFKC"),
  );

export function affectPriority(entry: MemoryEntry) {
  const { positive, negative } = entry.annotations?.affect ?? expressedAffect(entry.value ?? "");
  return positive * 0.0011 - negative * 0.002;
}

const generic = new Set(
  "about please recall remember show tell information detail profile project user event preference decision general what when where how about okay thanks 最近 之前 之前说 以前 知道 记得 記得 哪些 什么 什麼 哪裡 哪里 情况 情況 资料 資料 有关 有關 关于 關於 我们 我們 用户 用戶 项目 專案 发生 發生 补充 補充 记忆 記憶 好的 谢谢 謝謝".split(
    " ",
  ),
);
function terms(value: string, query = false) {
  // Retain short identifiers from the evidence without matching every two-letter word.
  const identifiers = new Set(
    Array.from(value.normalize("NFKC").matchAll(/\b[A-Z][A-Z0-9]\b/gu), ([name]) => name.toLowerCase()),
  );
  const tokens = memorySearchAnalyzer.tokens(value);
  // The segmenter can split an unfamiliar Han name entirely into single characters.
  for (const { 0: span } of value.normalize("NFKC").matchAll(/\p{Script=Han}{2,}/gu)) {
    const chars = Array.from(span);
    for (let i = 1; i < chars.length; i++) tokens.push(chars[i - 1]! + chars[i]!);
  }
  return [...new Set(tokens)].filter(
    (term) =>
      !generic.has(term) &&
      (term.length >= 3 ||
        (term.length === 2 &&
          (/\p{Script=Han}/u.test(term) || identifiers.has(term) || (query && /^[a-z][a-z0-9]$/u.test(term))))),
  );
}
export function memoryAssociationVector(entry: Pick<MemoryEntry, "key" | "title" | "value" | "annotations">) {
  const vector = new Map<string, number>();
  const include = (value: string, weight: number) => {
    for (const term of terms(value)) vector.set(term, Math.max(vector.get(term) ?? 0, weight));
  };
  include(entry.value ?? "", 1);
  include(entry.title ?? "", 3);
  include(entry.key, 2);
  if (entry.annotations) {
    for (const keyword of entry.annotations.keywords) include(keyword, 3);
    for (const alias of entry.annotations.aliases) include(alias, 2);
    for (const part of entry.annotations.path) include(part, 2);
  }
  return vector;
}

export function associationDocuments(entries: MemoryEntry[], salt: string) {
  const active = new Map(entries.map((entry) => [entry.id, entry]));
  return memorySearchDocuments(entries, salt).map((document) => {
    const entry = active.get(document.id)!;
    const annotations = entry.annotations;
    return {
      ...document,
      text: [
        entry.value,
        ...(annotations?.keywords ?? []),
        ...(annotations?.aliases ?? []),
        ...(annotations?.path ?? []),
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 1800),
    };
  });
}

export function associationRanks(
  prompt: string,
  entries: readonly MemoryEntry[],
  verified: (entry: MemoryEntry) => boolean,
  now: number,
) {
  const text = visibleHarnessText(prompt);
  const query = terms(text, true);
  const result = new Map<string, number>();
  if (!query.length || !text.trim()) return result;
  const asksRecent = /最近|近期|[剛刚][剛刚]|上次|\b(?:recently|latest|last)\b/iu.test(text);
  for (const entry of entries) {
    if (entry.team || !verified(entry)) continue;
    const vector = memoryAssociationVector(entry);
    const overlap = query.filter((term) => vector.has(term));
    if (!overlap.length) continue;
    const norm = Math.hypot(...vector.values());
    const relevance = overlap.reduce((sum, term) => sum + vector.get(term)!, 0) / (norm * Math.sqrt(query.length));
    const directName =
      !!entry.title &&
      entry.title.length >= 2 &&
      text.normalize("NFKC").toLowerCase().includes(entry.title.toLowerCase());
    if (!directName && overlap.length === 1 && query.length > 3 && relevance < 0.27) continue;
    const sources = new Set(entry.sources.map(({ conversationId, messageId }) => conversationId + ":" + messageId));
    const reinforced = Math.min(24, Math.max(0, Math.log2(sources.size || 1)) * 12);
    const priority = Math.min(100, (entry.annotations?.importance ?? 45) + reinforced) / 1000;
    const recency = asksRecent && entry.recordedAt ? 0.12 / (1 + Math.max(0, now - entry.recordedAt) / 86400000) : 0;
    result.set(entry.id, relevance + priority + memoryPriority(entry, now) + recency + (directName ? 0.3 : 0));
  }
  return result;
}

// Rank candidate identities for model review. A rare shared term carries more
// evidence than a category name repeated across the entire catalog.
export function organizationCandidates(entries: readonly MemoryOrganizationEntry[], corpus: string) {
  const wanted = new Set(terms(corpus, true));
  const frequency = new Map<string, number>();
  const rows = entries.map((entry) => {
    const vector = memoryAssociationVector({
      key: entry.key,
      title: [entry.title, ...(entry.path ?? [])].join(" "),
      value: entry.value?.slice(0, 320) ?? null,
    });
    const hits = [...vector].filter(([term]) => wanted.has(term));
    for (const [term] of hits) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { entry, hits };
  });
  const lower = corpus.toLowerCase();
  return rows
    .map(({ entry, hits }) => ({
      entry,
      score:
        (entry.title && lower.includes(entry.title.toLowerCase()) ? 4 : 0) +
        hits.reduce((sum, [term, w]) => sum + w * Math.log1p(entries.length / frequency.get(term)!), 0),
    }))
    .sort((a, b) => b.score - a.score || (b.entry.recordedAt ?? 0) - (a.entry.recordedAt ?? 0))
    .slice(0, 64)
    .map((row) => row.entry);
}
