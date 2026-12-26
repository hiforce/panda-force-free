import { CLI_CAPABILITIES, CliError, cliId, cliText } from "../../../shared/cli/contracts.js";
import type { CliClientRecord, CliKeyRecord } from "./ports.js";

const time = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const optionalTime = (value: unknown) => value === null || time(value);
export function storedCliClient(row: CliClientRecord): CliClientRecord {
  try {
    cliId(row.id);
    cliText(row.owner, 1024);
    cliText(row.name, 80);
    if (!["codex", "claude", "cli"].includes(row.kind) || !time(row.createdAt) || !optionalTime(row.revokedAt))
      throw Error("Invalid client record");
    return row;
  } catch {
    throw new CliError("unavailable", 503);
  }
}
/** Corrupt durable grants fail closed instead of being treated as a partially valid permission set. */
export function storedCliKey(row: Record<string, unknown>): CliKeyRecord {
  try {
    const storedProjects: unknown = JSON.parse(String(row.projects)),
      dynamic = storedProjects === "allAccessible",
      projects = dynamic ? [] : storedProjects,
      capabilities: unknown = JSON.parse(String(row.capabilities));
    cliId(row.clientId);
    cliText(row.owner, 1024);
    if (
      typeof row.keyId !== "string" ||
      !/^[a-f0-9]{24}$/.test(row.keyId) ||
      typeof row.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.digest) ||
      !Array.isArray(projects) ||
      (!dynamic && !projects.length) ||
      projects.length > 64 ||
      projects.some((project) => cliId(project) !== project) ||
      new Set(projects).size !== projects.length ||
      !Array.isArray(capabilities) ||
      !capabilities.length ||
      capabilities.length > CLI_CAPABILITIES.length ||
      capabilities.some((capability) => !CLI_CAPABILITIES.includes(capability)) ||
      new Set(capabilities).size !== capabilities.length ||
      !time(row.createdAt) ||
      !time(row.expiresAt) ||
      !optionalTime(row.revokedAt) ||
      !optionalTime(row.lastUsedAt)
    )
      throw Error("Invalid credential record");
    return {
      keyId: row.keyId,
      clientId: row.clientId as string,
      owner: row.owner as string,
      digest: row.digest,
      projects,
      ...(dynamic ? { projectScope: "allAccessible" } : {}),
      capabilities,
      createdAt: row.createdAt as number,
      expiresAt: row.expiresAt as number,
      revokedAt: row.revokedAt as number | null,
      lastUsedAt: row.lastUsedAt as number | null,
    };
  } catch {
    throw new CliError("unavailable", 503);
  }
}

export const serializeCliProjects = ({ projectScope, projects }: CliKeyRecord) =>
  JSON.stringify(projectScope === "allAccessible" ? "allAccessible" : projects);

type Pair = { client: CliClientRecord; key: CliKeyRecord };
export function credentialPair(row: Record<string, unknown>, integer: (value: unknown) => number): Pair {
  if (row.cOwner !== row.owner || row.cId !== row.clientId) throw new CliError("unavailable", 503);
  const nullableTime = (value: unknown) => (value === null ? null : integer(value));
  const client = storedCliClient({
    id: String(row.cId),
    owner: String(row.cOwner),
    name: String(row.cName),
    kind: row.cKind as CliClientRecord["kind"],
    createdAt: integer(row.cCreatedAt),
    revokedAt: nullableTime(row.cRevokedAt),
  });
  return {
    client,
    key: storedCliKey({
      ...row,
      createdAt: integer(row.createdAt),
      expiresAt: integer(row.expiresAt),
      revokedAt: nullableTime(row.revokedAt),
      lastUsedAt: nullableTime(row.lastUsedAt),
    }),
  };
}
export function checkGrantOwner(client: CliClientRecord, key: CliKeyRecord) {
  if (client.owner !== key.owner || client.id !== key.clientId) throw new CliError("invalidInput");
}
export function credentialError(error: unknown) {
  if (error instanceof CliError) return error;
  const failure = new CliError("unavailable", 503);
  failure.cause = error;
  return failure;
}
