import type { CliCapability } from "./contracts.js";
import { CLI_APPLICATION_COMMANDS } from "./application-commands.js";
export const CLI_COMMANDS = [
  ...CLI_APPLICATION_COMMANDS,
  {
    id: "media.list",
    words: ["media", "list"],
    capability: "media:read",
    summary: "List executor presets, connections and named credentials.",
    fields: [],
    required: [],
    personal: true,
  },
  {
    id: "media.connect",
    words: ["media", "connect"],
    capability: "media:connect",
    summary: "Test and save an executor using a named credential or a key from standard input.",
    fields: ["id", "revision", "preset", "model", "name", "baseUrl", "apiKey", "credentialId"],
    required: ["id", "revision", "preset"],
    personal: true,
    stdinSecret: "apiKey",
  },
  {
    id: "media.credentials.save",
    words: ["media", "credentials", "save"],
    capability: "media:connect",
    summary: "Create or update a named executor credential. Pass a new provider key through standard input.",
    fields: ["id", "revision", "target", "name", "baseUrl", "apiKey"],
    required: ["id", "revision", "target", "name"],
    personal: true,
    stdinSecret: "apiKey",
  },
  {
    id: "media.credentials.remove",
    words: ["media", "credentials", "remove"],
    capability: "media:connect",
    summary: "Remove a named executor credential and revoke access through its references.",
    fields: ["id", "revision"],
    required: ["id", "revision"],
    personal: true,
  },
  {
    id: "media.remove",
    words: ["media", "remove"],
    capability: "media:connect",
    summary: "Remove an owned executor connection at its expected revision.",
    fields: ["id", "revision"],
    required: ["id", "revision"],
    personal: true,
  },
  {
    id: "media.cli.list",
    words: ["media", "cli", "list"],
    capability: "media:admin",
    summary: "List the CLI packages prepared by the media worker.",
    fields: [],
    required: [],
    personal: true,
  },
  {
    id: "media.cli.instructions",
    words: ["media", "cli", "instructions"],
    capability: "media:admin",
    summary: "Read the reviewed installation and usage instructions for a CLI package.",
    fields: ["id", "revision"],
    required: ["id", "revision"],
    personal: true,
  },
  {
    id: "media.cli.register",
    words: ["media", "cli", "register"],
    capability: "media:admin",
    summary: "Verify and register the exact reviewed package on the media worker.",
    fields: ["id", "revision", "fingerprint"],
    required: ["id", "revision", "fingerprint"],
    personal: true,
  },
  {
    id: "memory.search",
    words: ["memory", "search"],
    capability: "memory:read",
    summary: "Read authorized project memory entries with an optional text query.",
    fields: ["project", "query", "offset"],
    required: ["project"],
  },
  {
    id: "memory.status",
    words: ["memory", "status"],
    capability: "memory:read",
    summary: "Read the memory organization status for an owned project conversation.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "memory.organize",
    words: ["memory", "organize"],
    capability: "memory:organize",
    summary: "Queue an explicit seven- or thirty-day organization task for an owned project conversation.",
    fields: ["project", "id", "days", "requestId"],
    required: ["project", "id", "days", "requestId"],
  },
  {
    id: "sources.list",
    words: ["sources", "list"],
    capability: "content:read",
    summary: "List saved document, web or slide originals with explicit kinds and a pagination head.",
    fields: ["project", "contentKinds", "search", "offset", "head"],
    required: ["project"],
  },
  {
    id: "sources.read",
    words: ["sources", "read"],
    capability: "content:read",
    summary: "Read verified saved-original text and sections, optionally pinned to an exact version.",
    fields: ["project", "id", "contentKinds", "sourceVersion"],
    required: ["project", "id"],
  },
  {
    id: "spaces.list",
    words: ["spaces", "list"],
    capability: "content:read",
    summary: "List document spaces available in an authorized project.",
    fields: ["project"],
    required: ["project"],
  },
  {
    id: "documents.list",
    words: ["documents", "list"],
    capability: "content:read",
    summary: "List saved documents in one authorized space.",
    fields: ["project", "space", "search", "offset"],
    required: ["project"],
  },
  {
    id: "documents.read",
    words: ["documents", "read"],
    capability: "content:read",
    summary: "Read a saved document and its exact version.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "search.status",
    words: ["search", "status"],
    capability: "search:read",
    summary: "Read index readiness without running a search, creating an index or calling an embedding service.",
    fields: ["project"],
    required: ["project"],
  },
  {
    id: "search.query",
    words: ["search", "query"],
    capability: "search:read",
    summary: "Search saved documents by text, or approved knowledge with explicit semantic or hybrid mode.",
    fields: ["project", "query", "mode", "cursor"],
    required: ["project", "query"],
    semanticCapability: "knowledge:records:read",
  },
  {
    id: "knowledge.records.read",
    words: ["knowledge", "records", "read"],
    capability: "knowledge:records:read",
    summary: "Read approved project knowledge and its source evidence, without exposing private task state.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "knowledge.list",
    words: ["knowledge", "list"],
    capability: "knowledge:read",
    summary: "List a page of your knowledge tasks in one authorized space.",
    fields: ["project", "cursor"],
    required: ["project"],
  },
  {
    id: "knowledge.status",
    words: ["knowledge", "status"],
    capability: "knowledge:read",
    summary: "Read task progress without loading its source bodies.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "knowledge.read",
    words: ["knowledge", "read"],
    capability: "knowledge:read",
    summary: "Read your private knowledge task, draft, questions and outcome using its task ID.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "knowledge.create",
    words: ["knowledge", "create"],
    capability: "knowledge:write",
    summary: "Create a reviewable knowledge task using a stable operation ID.",
    fields: ["project", "id", "ids", "purpose", "contentKinds"],
    required: ["project", "id", "ids", "purpose"],
  },
  {
    id: "knowledge.answer",
    words: ["knowledge", "answer"],
    capability: "knowledge:write",
    summary: "Answer pending knowledge questions.",
    fields: ["project", "id", "answers"],
    required: ["project", "id", "answers"],
  },
  {
    id: "knowledge.edit",
    words: ["knowledge", "edit"],
    capability: "knowledge:write",
    summary: "Edit a draft with its expected revision.",
    fields: ["project", "id", "revision", "draft"],
    required: ["project", "id", "revision", "draft"],
  },
  {
    id: "knowledge.approve",
    words: ["knowledge", "approve"],
    capability: "knowledge:approve",
    summary: "Approve the exact draft revision and save it to files and Git.",
    fields: ["project", "id", "revision", "previousState"],
    required: ["project", "id", "revision"],
  },
  {
    id: "knowledge.previous",
    words: ["knowledge", "previous"],
    capability: "knowledge:read",
    summary: "Read the saved knowledge snapshot captured by one of your private tasks.",
    fields: ["project", "id", "offset"],
    required: ["project", "id"],
  },
  {
    id: "knowledge.cancel",
    words: ["knowledge", "cancel"],
    capability: "knowledge:write",
    summary: "Cancel a knowledge task.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
  {
    id: "knowledge.retry",
    words: ["knowledge", "retry"],
    capability: "knowledge:write",
    summary: "Retry a failed knowledge task without duplicating its operation.",
    fields: ["project", "id"],
    required: ["project", "id"],
  },
] as const satisfies readonly {
  id: string;
  words: readonly string[];
  capability?: CliCapability;
  summary: string;
  fields: readonly string[];
  required: readonly string[];
  semanticCapability?: CliCapability;
  personal?: true;
  stdinSecret?: string;
  scope?: "account" | "project" | "personal";
  legacyProject?: true;
  mcp?: true;
}[];
export type CliCommand = (typeof CLI_COMMANDS)[number];
export type CliCommandId = CliCommand["id"];
export const cliFlagName = (field: string) => field.replace(/[A-Z]/g, (char) => "-" + char.toLowerCase());
export const cliCommandFlag = (spec: CliCommand, field: string) =>
  "stdinSecret" in spec && spec.stdinSecret === field ? cliFlagName(field) + "-stdin" : cliFlagName(field);
export const CLI_MCP_COMMANDS = CLI_COMMANDS.filter(
  (spec) => !("personal" in spec) && (!("scope" in spec) || "mcp" in spec),
);

const writeCommands = new Set<CliCommandId>([
  "knowledge.create",
  "knowledge.answer",
  "knowledge.edit",
  "knowledge.approve",
  "knowledge.cancel",
  "knowledge.retry",
  "memory.organize",
  "media.connect",
  "media.credentials.save",
  "media.credentials.remove",
  "media.remove",
  "media.cli.register",
]);
const destructiveCommands = new Set<CliCommandId>(["media.credentials.remove", "media.remove"]);

export function cliCommandAnnotations(spec: CliCommand) {
  const readOnly = !writeCommands.has(spec.id) && !("effect" in spec && spec.effect === "write");
  return {
    readOnlyHint: readOnly,
    destructiveHint: destructiveCommands.has(spec.id),
    idempotentHint:
      ("idempotent" in spec && spec.idempotent && spec.id !== "assistants.keys.issue") ||
      (readOnly && spec.id !== "search.query") ||
      spec.id === "knowledge.create" ||
      spec.id === "memory.organize",
    openWorldHint: false,
  };
}
