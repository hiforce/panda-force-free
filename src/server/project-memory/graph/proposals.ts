import { CliError } from "../../../shared/cli/contracts.js";
import { isRecord } from "../../../shared/records.js";
import {
  memoryEntityKinds,
  memoryEventStatuses,
  memoryGraphRoles,
  type MemoryEntityMention,
  type MemoryGraphEvidence,
} from "../../../shared/project-memory/graph.js";
import { verifiedMemoryTitle } from "../rules.js";

const authorMention = /^(?:我(?:的)?|本人|i|me|my|myself)$/iu;
const eventEvidence = {
  planned:
    /打算|[計计][劃划畫画]|[準准][備备]|[預预][約约定]|想去|要去|想[帶带]|要[帶带]|將|将|\b(?:intend(?:ed)?|plan(?:ned)?|will|booked|scheduled|rescheduled)\b/iu,
  occurred:
    /[已经經]去了|去了|到[過过]|完成|[舉举]行|已[結结]束|\b(?:went|visited|completed|happened|held|took place|finished)\b/iu,
  cancelled: /取消|作[廢废]|不去了|改不去了|\b(?:cancelled|canceled|called off|scrapped)\b/iu,
};
const negatedEvent =
  /(?:并[未没沒]|[未没沒](?:有)?|尚未|不曾|不会|不會|并不|並不)\s*(?:取消|完成|[舉举]行|去)|\b(?:not|never|didn['’]t|won['’]t)\s+(?:(?:been|be|going to)\s+)?(?:go|visit|complet|cancel|plan|happen)/iu;
const validCalendarDate = (text: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) return false;
  const date = new Date(text);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

function quotedText(input: unknown, quote: string, max = 64): string {
  if (
    typeof input !== "string" ||
    input.length > max ||
    !input.trim() ||
    input.trim() !== input ||
    !quote.includes(input) ||
    (max === 64 && !verifiedMemoryTitle(input))
  )
    throw new CliError("invalidInput");
  return input;
}

function mention(input: unknown, quote: string): MemoryEntityMention {
  if (!isRecord(input) || !memoryEntityKinds.some((kind) => kind === input.kind)) throw new CliError("invalidInput");
  const label = quotedText(input.label, quote);
  if (input.author !== undefined) {
    if (
      input.author !== true ||
      input.kind !== "person" ||
      !authorMention.test(label) ||
      input.identity !== undefined ||
      input.aliases !== undefined
    )
      throw new CliError("invalidInput");
    return { kind: "person", label, author: true };
  }
  const identity = input.identity === undefined ? undefined : quotedText(input.identity, quote);
  if (identity && (identity === label || !identity.includes(label))) throw new CliError("invalidInput");
  const aliases = input.aliases === undefined ? [] : input.aliases;
  if (!Array.isArray(aliases) || aliases.length > 4) throw new CliError("invalidInput");
  return {
    kind: input.kind as MemoryEntityMention["kind"],
    label,
    ...(identity ? { identity } : {}),
    ...(aliases.length ? { aliases: [...new Set(aliases.map((alias) => quotedText(alias, quote)))] } : {}),
  };
}

/** Graph assertions may only mention actors, identities, and dates supported by the submitted span. */
export function parseGraphEvidence(input: unknown, quote: string): MemoryGraphEvidence | undefined {
  if (input === undefined) return;
  if (!isRecord(input) || !Array.isArray(input.assertions) || input.assertions.length > 8)
    throw new CliError("invalidInput");
  const assertions: MemoryGraphEvidence["assertions"] = input.assertions.map((row: unknown) => {
    if (!isRecord(row)) throw new CliError("invalidInput");
    const role = memoryGraphRoles.find((role) => role === row.role);
    if (!role) throw new CliError("invalidInput");
    const proof = quotedText(row.quote, quote, 360);
    const object = mention(row.object, proof);
    const subject = row.subject === undefined ? undefined : mention(row.subject, proof);
    if (
      (role === "destination" && object.kind !== "place") ||
      (role === "tookPlaceAt" && (subject || object.kind !== "place")) ||
      (role === "locatedIn" && (subject?.kind !== "place" || object.kind !== "place"))
    )
      throw new CliError("invalidInput");
    if ((role === "parentOf" || role === "family") && (subject?.kind !== "person" || object.kind !== "person"))
      throw new CliError("invalidInput");
    return { ...(subject ? { subject } : {}), role, object, quote: proof };
  });
  const event = input.event;
  if (event === undefined) return assertions.length ? { assertions } : undefined;
  if (!isRecord(event)) throw new CliError("invalidInput");
  const status = memoryEventStatuses.find((state) => state === event.status);
  if (!status) throw new CliError("invalidInput");
  const evidence = quotedText(event.evidence, quote, 360);
  if (negatedEvent.test(evidence) || !eventEvidence[status].test(evidence)) throw new CliError("invalidInput");
  const time = event.time === undefined ? undefined : quotedText(event.time, quote);
  const date = event.date === undefined ? undefined : quotedText(event.date, quote);
  if (date && !validCalendarDate(date)) throw new CliError("invalidInput");
  return { event: { status, ...(time ? { time } : {}), ...(date ? { date } : {}) }, assertions };
}

const mentionSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: memoryEntityKinds },
    label: { type: "string" },
    author: { type: "boolean", enum: [true] },
    identity: { type: "string" },
    aliases: { type: "array", maxItems: 4, items: { type: "string" } },
  },
  required: ["kind", "label"],
  additionalProperties: false,
};

export const graphEvidenceSchema = {
  type: "object",
  properties: {
    assertions: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          subject: mentionSchema,
          role: { type: "string", enum: memoryGraphRoles },
          object: mentionSchema,
          quote: { type: "string" },
        },
        required: ["role", "object", "quote"],
        additionalProperties: false,
      },
    },
    event: {
      type: "object",
      properties: {
        status: { type: "string", enum: memoryEventStatuses },
        evidence: { type: "string" },
        time: { type: "string" },
        date: { type: "string" },
      },
      required: ["status", "evidence"],
      additionalProperties: false,
    },
  },
  required: ["assertions"],
  additionalProperties: false,
};
