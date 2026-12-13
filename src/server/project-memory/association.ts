import type { MemoryAnnotations, MemoryEntry } from "../../shared/project-memory/contracts.js";
import { memorySearchAnalyzer, memorySearchDocuments } from "./search-documents.js";
import { memoryPriority } from "./priority.js";
import { visibleHarnessText } from "../../shared/harness/text.js";

export const memoryKinds = ["fact", "preference", "decision", "event"] as const;

export function imageMemoryScore(excerpt: string) {
  const described = terms(excerpt).length >= 4;
  const image = /[圖图]片|照片|相片|[這这]張|[這这]张|\b(?:image|photo|picture)\b/iu.test(excerpt);
  if (!described || !image) return 0;
  if (/[記记]住|[請请]保[留存]|\b(?:remember|save to project memory)\b/iu.test(excerpt)) return 90;
  return /重要|[紀纪]念|里程碑|\b(?:illustrates an important|milestone)\b/iu.test(excerpt) ? 76 : 0;
}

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
function terms(value: string) {
  const tokens = memorySearchAnalyzer.tokens(value);
  // The segmenter can split an unfamiliar Han name entirely into single characters.
  for (const { 0: span } of value.normalize("NFKC").matchAll(/\p{Script=Han}{2,}/gu)) {
    const chars = Array.from(span);
    for (let i = 1; i < chars.length; i++) tokens.push(chars[i - 1]! + chars[i]!);
  }
  return [...new Set(tokens)].filter(
    (term) => term.length >= (/\p{Script=Han}/u.test(term) ? 2 : 3) && !generic.has(term),
  );
}
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Episode text is a literal author span. Questions alone don't assert an event. */
export function memoryEpisodes(excerpt: string) {
  return Array.from(sentenceSegmenter.segment(excerpt)).flatMap(({ segment, index }) => {
    const value = segment.trim();
    if (!value || /[?？]$/u.test(value)) return [];
    const start = index + segment.indexOf(value);
    return Array.from(value.matchAll(/.{1,220}/gu), (match) => {
      const value = match[0];
      const keywords = terms(value).slice(0, 12);
      const emphasized = /[記记]住|很重要|[請请]保[留存]|\b(?:remember this|important|make a note)\b/iu.test(value);
      return {
        value,
        start: start + match.index,
        end: start + match.index + value.length,
        annotations: {
          kind: "event",
          keywords,
          aliases: [],
          path: ["history"],
          importance: emphasized ? 75 : 15,
          affect: expressedAffect(value),
        } satisfies MemoryAnnotations,
      };
    }).filter(({ annotations }) => annotations.keywords.length >= (annotations.importance > 15 ? 1 : 2));
  });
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
  const query = terms(text);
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
