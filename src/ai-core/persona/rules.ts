import { utf8ByteLength } from "../internal/utf8.js";
export function checkedRuleMap(data: unknown, limits: { perField: number; entries: number; totalBytes: number }) {
  if (![limits.perField, limits.entries, limits.totalBytes].every((n) => Number.isSafeInteger(n) && n > 0))
    throw Error("invalidRules");
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("invalidRules");
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (
      !/^[a-z][a-z0-9_]{0,35}$/.test(key) ||
      key in Object.prototype ||
      typeof raw !== "string" ||
      raw.length > limits.perField ||
      /[\p{Cc}\p{Cf}\p{Cs}<>{}]|LOOKUP_|candidates/iu.test(raw.replaceAll("\n", ""))
    )
      throw Error("invalidRules");
    if (raw.trim()) result[key] = raw.trim();
  }
  if (
    Object.keys(result).length > limits.entries ||
    utf8ByteLength(JSON.stringify(JSON.stringify(result))) > limits.totalBytes
  )
    throw Error("rulesTooLong");
  return Object.freeze(result);
}

export function checkedTemplateField(value: unknown, maxLength: number) {
  if (
    !Number.isSafeInteger(maxLength) ||
    typeof value !== "string" ||
    !value.trim() ||
    value.length > maxLength ||
    /[\p{Cc}\p{Cf}\p{Cs}<>{}]|LOOKUP_|candidates|panda_memory_search/iu.test(value.replaceAll("\n", ""))
  )
    throw Error("invalidTemplates");
  return value.trim();
}
