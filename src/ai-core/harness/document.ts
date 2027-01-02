import { unsafe } from "./control.js";
import { utf8ByteLength } from "../internal/utf8.js";
export function validDocumentText(value: unknown, limit: number): value is string {
  if (typeof value !== "string" || unsafe(value) || /[\ud800-\udfff]/u.test(value)) return false;
  // Include evidence escaping and the outer Responses JSON string. Never accept a file
  // whose serialized text alone cannot be read back on the next turn.
  const quoted = JSON.stringify(value).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e");
  return utf8ByteLength(JSON.stringify(quoted)) <= limit;
}
