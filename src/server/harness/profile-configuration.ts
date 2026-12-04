import { createHash } from "node:crypto";
import { chmod, mkdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";

export function profileEntries(value: string | undefined): Record<string, unknown>[] {
  if (!value) return [];
  try {
    const entries: unknown = JSON.parse(value);
    if (Array.isArray(entries) && entries.length <= 32 && entries.every(isRecord)) return entries;
  } catch {}
  throw new HarnessError("invalidInput");
}

export function profileIdentity(profile: Record<string, unknown>) {
  if (
    typeof profile.id !== "string" ||
    typeof profile.name !== "string" ||
    !profile.name.trim() ||
    profile.name.length > 80
  )
    throw new HarnessError("invalidInput");
  return { id: profile.id, name: profile.name.trim() };
}

export function operatorPath(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value)) throw new HarnessError("invalidInput");
  return value;
}

export function operatorSocketPath(value: unknown) {
  const path = operatorPath(value);
  if (Buffer.byteLength(path) > 100) throw new HarnessError("invalidInput");
  return path;
}

export function profileEnvironment(env: NodeJS.ProcessEnv, names: readonly string[]): NodeJS.ProcessEnv {
  const selected: NodeJS.ProcessEnv = {};
  for (const name of names) if (env[name]) selected[name] = env[name];
  return selected;
}

export async function assertPrivateAccountHome(home: string) {
  const account = await stat(home).catch(() => null);
  if (!account) throw new HarnessError("unavailable", 503);
  if (
    !account.isDirectory() ||
    (account.mode & 0o077) !== 0 ||
    (process.getuid && account.uid !== process.getuid()) ||
    (await realpath(home)) !== home
  )
    throw new HarnessError("forbidden", 403);
}

export async function prepareProfileHome(stateRoot: string, ...scope: string[]) {
  const home = resolve(stateRoot, "harness", "native", createHash("sha256").update(scope.join("\0")).digest("hex"));
  await mkdir(home, { recursive: true, mode: 0o700 });
  if ((await realpath(home)) !== home) throw new HarnessError("forbidden", 403);
  await chmod(home, 0o700);
  return home;
}
