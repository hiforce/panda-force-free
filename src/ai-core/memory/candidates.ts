import { evidenceOffset } from "./organization.js";
import { utf8ByteLength } from "../internal/utf8.js";
export type PersonChoice =
  | { action: "new"; slot: string; relation: string; collective?: true }
  | { action: "reuse"; id: string; source: string; relation: string };

export interface Candidate {
  subject?: string;
  person?: PersonChoice;
  /** Only individual handles present in this training request can be participants. */
  members?: readonly { id: string; source: string }[];
  /** Authorized prior turn providing the subject only. Never parsed from a model row. */
  subjectOrigin?: string;
  key: string;
  scope: string;
  value: string;
  quote: string;
  offset: number;
  intent: "decision" | "proposal" | "uncertain";
}
export interface CandidatePolicy {
  minimumQuote: number;
  allowLiteralPersonalFacts?: boolean;
  personalSubject?: boolean;
  normalize: (key: string) => string;
  safe: (value: string) => boolean;
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function subject(row: Record<string, unknown>, policy: CandidatePolicy) {
  const { key, scope } = row;
  const keyPattern = policy.personalSubject ? /^[\p{L}\p{M}\p{N}_. ’'-]{1,80}$/u : /^[\p{L}\p{N}_. -]{1,80}$/u;
  if (typeof key !== "string" || !keyPattern.test(key)) return;
  if (typeof scope !== "string" || !/^[\p{L}\p{N}_. -]{1,48}$/u.test(scope)) return;
  const result = { key: policy.normalize(key), scope: policy.normalize(scope) };
  return result.key && result.scope ? result : undefined;
}
function position(text: string, quote: unknown, min: number) {
  if (typeof quote !== "string" || quote.trim() !== quote || quote.length < min || quote.length > 240) return;
  const offset = evidenceOffset(text, quote);
  if (offset < 0) return;
  return { quote, offset };
}
function validIntent(value: unknown) {
  return value === "decision" || value === "proposal" || value === "uncertain";
}
// Some models label literal facts as statements. Never reinterpret project decisions,
// uncertain claims or a paraphrase lacking a verbatim match in its own evidence.
function candidateIntent(row: Record<string, unknown>, policy: CandidatePolicy, value: string, quote: string) {
  if (validIntent(row.intent)) return row.intent;
  if (!policy.allowLiteralPersonalFacts || row.scope !== "personal") return;
  if ((row.intent === "statement" || row.intent === "fact") && quote.includes(value)) return "decision";
}
// Adapt the model's structured fact to the shared, source-checked evidence contract.
// The model cannot select the memory scope or grant itself write access.
function point(row: Record<string, unknown>) {
  if (
    Object.keys(row).length !== 4 ||
    !("subject" in row) ||
    !("topic" in row) ||
    !("factor" in row) ||
    !("quote" in row)
  )
    return;
  return {
    subject: row.subject,
    key: row.topic,
    scope: "personal",
    value: row.factor,
    quote: row.quote,
    intent: "decision",
  };
}
function validLabel(label: unknown, policy: CandidatePolicy): label is string {
  if (
    typeof label !== "string" ||
    !/^[\p{L}\p{M}\p{N}_. ’'-]{1,64}$/u.test(label) ||
    !label.trim() ||
    !policy.safe(label)
  )
    return false;
  return true;
}
function parse(text: string, row: unknown, policy: CandidatePolicy): Candidate | null {
  if (!object(row)) return null;
  const { value } = row;
  if (typeof value !== "string" || !value.trim() || value.length > 240 || !policy.safe(value)) return null;
  const names = subject(row, policy),
    source = position(text, row.quote, policy.minimumQuote);
  if (!names || !source) return null;
  const intent = candidateIntent(row, policy, value.trim(), source.quote);
  if (!intent) return null;
  // A substring can omit negation or the person a fact describes. Preserve the full quote for aliases.
  if (row.intent !== intent && !policy.safe(source.quote)) return null;
  const body = row.intent === intent ? value.trim() : source.quote;
  if (policy.personalSubject && row.subject !== undefined) {
    const label = row.subject;
    if (!validLabel(label, policy)) return null;
    return { ...names, ...source, subject: label.trim(), value: body, intent };
  }
  return { ...names, ...source, value: body, intent };
}
/** Require unique, contiguous source evidence. A valid candidate grants no visibility. */
export function memoryCandidates(text: string, output: string, policy: CandidatePolicy) {
  if (!output || utf8ByteLength(output) > 4096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  if (!object(parsed) || !Array.isArray(parsed.candidates) || parsed.candidates.length > 4) return null;
  const result: Candidate[] = [];
  for (const raw of parsed.candidates) {
    const structured = policy.personalSubject && object(raw) && ("topic" in raw || "factor" in raw);
    const candidate = parse(text, structured ? point(raw) : raw, policy);
    if (!candidate) return null;
    result.push(policy.personalSubject && !structured ? { ...candidate, value: candidate.quote } : candidate);
  }
  return result;
}
export function reviewExcerpt(text: string, instructions: string) {
  return { prompt: JSON.stringify({ excerpt: text }), instructions };
}

export const memoryCredentialPattern =
  /\b(?:password|secret|credential|api.?key|access.?token|private.?key)\b|\b(?:sk|xai|ghp|gho|ghs|xoxb|xoxp)[-_][\w-]{12,}|密码|密碼|凭据|憑證|密钥|金鑰|令牌|-----BEGIN|\bBearer\s|https?:\/\/[^\s/]+:[^\s/]+@/iu;
export const memoryControlPattern = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
