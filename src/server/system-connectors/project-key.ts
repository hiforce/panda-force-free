import { createHash } from "node:crypto";
import type { RecordStore } from "../storage-records/contracts.js";
import { ConnectorError } from "./errors.js";
import { isRecord } from "../../shared/records.js";

export const repositoryKind = "system-project-repository";
export const repositoryKey = (owner: string, project: string) =>
  repositoryKind +
  ":" +
  createHash("sha256")
    .update(JSON.stringify([owner, project]))
    .digest("hex");

export const projectKeyPattern =
  /^local-ssh:([0-9a-f]{64}):([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

export function projectKeyPrefix(owner: string, project: string) {
  return "local-ssh:" + repositoryKey(owner, project).slice(repositoryKind.length + 1) + ":";
}

export interface LocalTrust {
  hostKey: string;
  fingerprint: string;
  identityPin: string;
}

export function localTrust(value: unknown): LocalTrust {
  if (
    !isRecord(value) ||
    typeof value.hostKey !== "string" ||
    value.hostKey.length > 8192 ||
    typeof value.fingerprint !== "string" ||
    typeof value.identityPin !== "string"
  )
    throw new ConnectorError("invalidInput");
  return { hostKey: value.hostKey, fingerprint: value.fingerprint, identityPin: value.identityPin };
}

// Reference the existing registration. Removal invalidates the reference even
// if a later checkout uses the same path or the same repository URL.
export async function readProjectKey(store: RecordStore, id: string) {
  const match = projectKeyPattern.exec(id);
  if (!match) throw new ConnectorError("invalidInput");
  const row = await store.read(repositoryKind + ":" + match[1]);
  if (row?.kind !== repositoryKind) throw new ConnectorError("notFound");
  const entries: unknown = JSON.parse(row.data);
  const entry = Array.isArray(entries) && entries.find((item) => item.id === match[2] && item.connectorId === id);
  if (!entry || typeof entry.repository !== "string") throw new ConnectorError("notFound");
  return { repository: entry.repository as string, ...localTrust(entry.localKey) };
}
