import { lookupPrefix, unsafe } from "./control.js";
type ReadClaims = (line: string) => string[] | null;

// Distinguish the reserved envelope from other JSON without guessing from a
// single property name. Never release a partial reserved key at end of stream.
function incomplete(text: string) {
  const key = text.slice(1).trimStart();
  return (
    key.startsWith('"') &&
    (['"candidates"', '"used"'].some((name) => name.startsWith(key)) || /^"(?:candidates|used)"\s*(?::|$)/u.test(key))
  );
}

function control(text: string) {
  try {
    const row = JSON.parse(text);
    if (!Object.hasOwn(row, "candidates")) return false;
    const empty = Array.isArray(row.candidates) && !row.candidates.length;
    return Object.hasOwn(row, "used")
      ? empty || (Array.isArray(row.used) && Object.keys(row).length === 2)
      : empty && Object.keys(row).length === 1;
  } catch {
    return incomplete(text);
  }
}

// JSON strings may contain braces and escaped quotes. The simple framing
// state resets after each object; JSON.parse remains the syntax authority.
function objectBoundary() {
  let depth = 0,
    quoted = false,
    escaped = false;
  return (c: string) => {
    if (escaped) escaped = false;
    else if (quoted && c === "\\") escaped = true;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "{") depth++;
    else if (!quoted && c === "}") depth--;
    return depth === 0;
  };
}

// A declaration is a JSON object, not necessarily one line. Keep the existing
// validation separate from framing and never scan past arbitrary prose.
export function replyHeader() {
  const complete = objectBoundary();
  let before = "",
    object = "",
    closing = "",
    size = 0;
  let closed = false;
  function take(c: string) {
    if (!object && c !== "{") {
      before += c;
      return;
    }
    if (!object && before.trim() && !/^\s*```(?:json)?[ \t]*\r?\n\s*$/iu.test(before)) return false;
    if (!closed) {
      object += c;
      closed = complete(c);
      if (closed && !before.trim()) return true;
      return;
    }
    closing += c;
    if (c === "\n" && closing.trim()) return closing.trim() === "```";
  }
  return (delta: string) => {
    for (let i = 0; i < delta.length; i++) {
      if (++size > 4096) throw Error("personalOutputLimit");
      const done = take(delta[i]!);
      if (done === false) return null;
      if (done) return { object, rest: delta.slice(i + 1) };
    }
    return undefined;
  };
}

// Drop blank separator lines, but preserve indentation on the first *content*
// line even if its spaces arrive before the first visible character.
export function replyStart() {
  let indent = "";
  return (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (c === "\uFEFF") continue;
      if (/[\r\n\u2028\u2029]/u.test(c)) indent = "";
      else if (/\s/u.test(c)) {
        if (indent.length === 4096) return null;
        indent += c;
      } else return indent + text.slice(i);
    }
    return "";
  };
}

// A repeated declaration can confirm the first one, never change the facts
// attributed to this turn. Normal JSON and surrounding prose remain visible.
function declarations(read: ReadClaims, claims: () => readonly string[]) {
  const complete = objectBoundary();
  let pending = "";
  let separator = false;
  function verify(text: string) {
    const repeated = read(text);
    const first = claims();
    if (!repeated || repeated.length !== first.length || repeated.some((id) => !first.includes(id)))
      throw Error("conflictingEvidence");
  }
  function push(delta: string) {
    let result = "";
    for (const c of delta) {
      if (separator && (c === "\r" || c === "\n")) {
        separator = c === "\r";
        continue;
      }
      separator = false;
      if (!pending && c !== "{") {
        result += c;
        continue;
      }
      pending += c;
      if (pending.length > 4096) throw Error("personalOutputLimit");
      if (!complete(c)) continue;
      if (control(pending)) {
        verify(pending);
        separator = true;
      } else result += pending;
      pending = "";
    }
    return result;
  }
  function flush() {
    const tail = pending;
    pending = "";
    if (incomplete(tail)) throw Error("incompleteEvidence");
    return tail;
  }
  return { push, flush, incomplete: () => incomplete(pending) };
}

// Check for lookup markers after removing repeated envelopes. Otherwise a
// marker split around a hidden declaration could reappear in visible text.
export function replyText(read: ReadClaims, claims: () => readonly string[]) {
  const body = declarations(read, claims);
  let held = "";
  function push(delta: string, final: boolean) {
    let text = held;
    try {
      text += final ? body.flush() : body.push(delta);
    } catch {
      return null;
    }
    held = "";
    if (text.includes(lookupPrefix)) return null;
    if (!final) {
      for (let i = 1; i < lookupPrefix.length; i++) {
        if (text.endsWith(lookupPrefix.slice(0, i))) held = lookupPrefix.slice(0, i);
      }
    }
    return text.slice(0, text.length - held.length);
  }
  return { push, incomplete: body.incomplete };
}

// Prior answers can predate validation. Do not replay old labels into the next
// prompt or reinterpret them against a different turn's eligible evidence.
export function historyAnswer(answer: string) {
  let rest = answer;
  while (rest.trimStart().startsWith("{")) {
    const start = rest.trimStart();
    const complete = objectBoundary();
    let i = 0;
    while (i < start.length && !complete(start[i]!)) i++;
    if (i === start.length) return incomplete(start) ? "" : rest;
    if (!control(start.slice(0, i + 1))) break;
    rest = start.slice(i + 1).replace(/^\r?\n/u, "");
  }
  return rest;
}

export type DialoguePair = { user: string; answer?: string; id?: string };
/** Revalidate newest-first exchanges, stopping at the first untrusted gap. */
export function safeExchanges(source: readonly DialoguePair[], limit: number, hideIds: boolean) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const result: DialoguePair[] = [];
  for (const pair of source.slice(0, limit)) {
    if (!pair.user.trim() || unsafe(pair.user)) break;
    if (pair.answer !== undefined && unsafe(pair.answer)) break;
    const answer = pair.answer === undefined ? undefined : historyAnswer(pair.answer);
    if (answer !== undefined && !answer.trim()) break;
    result.push({ user: pair.user, answer, id: hideIds ? undefined : pair.id });
  }
  return result;
}
