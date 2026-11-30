export const CLI_PROTOCOL = 1 as const;
export const CLI_CAPABILITIES = [
  "content:read",
  "documents:write",
  "search:read",
  "knowledge:read",
  "knowledge:records:read",
  "knowledge:write",
  "knowledge:approve",
  "knowledge:rules:write",
  "memory:read",
  "memory:organize",
  "memory:preferences:write",
  "media:read",
  "media:connect",
  "media:admin",
  "runtimes:read",
  "runtimes:check",
  "system:read",
  "clients:read",
  "clients:write",
  "runtimes:write",
  "users:write",
  "projects:members:read",
  "projects:write",
  "skills:read",
  "skills:review",
  "skills:write",
  "templates:read",
  "templates:review",
  "templates:write",
  "assistants:read",
  "assistants:keys:read",
  "assistants:write",
  "assistants:keys:write",
  "creations:read",
  "assets:write",
  "creations:run",
  "creations:cancel",
  "jobs:read",
  "sessions:read",
  "sessions:write",
  "workspace:read",
  "builds:read",
  "builds:write",
  "publishing:read",
  "publishing:prepare",
  "publishing:write",
] as const;
export type CliCapability = (typeof CLI_CAPABILITIES)[number];
export type CliClientKind = "codex" | "claude" | "cli";
export interface CliRegistration {
  schema: 1;
  protocol: 1;
  server: string;
  clientId: string;
  kind: CliClientKind;
  credentialRef: "credentials.json";
}
export type CliProjectScope = "selected" | "allAccessible";
export interface CliGrant {
  clientId: string;
  keyId: string;
  owner: string;
  projects: string[];
  projectScope?: CliProjectScope;
  capabilities: CliCapability[];
  expiresAt: number;
}
export function cliGrantAllowsProject(grant: CliGrant, project: string) {
  return grant.projectScope === "allAccessible" || grant.projects.includes(project);
}
export type CliErrorCode =
  | "invalidInput"
  | "authenticationRequired"
  | "forbidden"
  | "notFound"
  | "conflict"
  | "limit"
  | "unavailable"
  | "configuration"
  | "notReady"
  | "indexChanged";
export class CliError extends Error {
  constructor(
    readonly code: CliErrorCode,
    readonly status = 400,
  ) {
    super(code);
  }
}
export function cliObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new CliError("invalidInput");
  return value as Record<string, unknown>;
}
export function cliText(value: unknown, max = 200): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    [...value].some((char) => char.charCodeAt(0) < 32)
  )
    throw new CliError("invalidInput");
  return value;
}
export function cliId(value: unknown): string {
  const text = cliText(value, 100);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(text)) throw new CliError("invalidInput");
  return text;
}
export function cliServer(value: unknown): string {
  const text = cliText(value, 2048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new CliError("invalidInput");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw new CliError("invalidInput");
  return url.origin;
}
export function cliRegistration(value: unknown): CliRegistration {
  const p = cliObject(value, ["schema", "protocol", "server", "clientId", "kind", "credentialRef"]);
  if (
    p.schema !== 1 ||
    p.protocol !== CLI_PROTOCOL ||
    !["codex", "claude", "cli"].includes(String(p.kind)) ||
    p.credentialRef !== "credentials.json"
  )
    throw new CliError("invalidInput");
  return {
    schema: 1,
    protocol: 1,
    server: cliServer(p.server),
    clientId: cliId(p.clientId),
    kind: p.kind as CliClientKind,
    credentialRef: "credentials.json",
  };
}

export function assistantCode(value: unknown) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{1,63}$/.test(value)) throw new CliError("invalidInput");
  return value;
}

export function assistantKey(value: unknown) {
  if (typeof value !== "string" || !/^pfb_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/.test(value))
    throw new CliError("authenticationRequired", 401);
  return value;
}
