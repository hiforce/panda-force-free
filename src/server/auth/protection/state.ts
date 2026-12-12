import type { RecordTransaction, StoredRecord } from "../../storage-records/contracts.js";
import type { SecretEnvelope } from "../../security/crypto/contracts.js";
import type { Challenge, Passkey } from "./factors.js";
import { digest } from "./factors.js";

export const profileKey = (id: string) => "auth-protection:" + id;
export type Reason = "device" | "region" | "failures" | "recovery" | "changed";
export interface Device {
  id: string;
  browser: string;
  address: string;
  region: string;
  agent: string;
  created: number;
  seen: number;
  verified: number;
  expires: number;
}
export interface ProtectionState {
  devices: Device[];
  known?: { fingerprint: string; region: string }[];
  closed: boolean;
  totp?: SecretEnvelope;
  last?: number;
  passkey?: Passkey;
  codes: string[];
  challenges: Challenge[];
  enrolling?: {
    enrollment: string;
    session: string;
    expires: number;
    secret?: SecretEnvelope;
    passkey?: Passkey;
    codes: string[];
  };
  events: { reason: Reason; at: number; address: string }[];
}
export function decode(row: StoredRecord | null): ProtectionState {
  return row ? JSON.parse(row.data) : { devices: [], closed: false, codes: [], challenges: [], events: [] };
}
export async function save(
  tx: RecordTransaction,
  id: string,
  row: StoredRecord | null,
  state: ProtectionState,
  now: number,
) {
  await tx.put(
    {
      id: profileKey(id),
      owner: "installation",
      kind: "auth-protection",
      data: JSON.stringify(state),
      revision: (row?.revision ?? 0) + 1,
      updatedAt: now,
    },
    row?.revision ?? null,
  );
}
export async function resetInstallation(tx: RecordTransaction, now: number) {
  const row = await tx.get(profileKey("installation"));
  if (!row) return;
  const state = decode(null);
  state.closed = true;
  state.events = [{ reason: "recovery", at: now, address: "" }, ...decode(row).events.slice(0, 19)];
  await save(tx, "installation", row, state, now);
}
export function current(state: ProtectionState, token: string, now: number) {
  const id = digest(token);
  return state.devices.find((d) => d.id === id && d.expires > now);
}
export function view(s: ProtectionState, token: string, now: number) {
  const id = digest(token);
  return {
    totp: !!s.totp,
    passkey: !!s.passkey,
    remaining: s.codes.length,
    events: s.events,
    devices: s.devices
      .filter((d) => d.expires > now)
      .map(({ id: key, agent, address, seen, created }) => ({
        id: key,
        agent,
        address,
        seen,
        created,
        current: key === id,
      })),
  };
}
