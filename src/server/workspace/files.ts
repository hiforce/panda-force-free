import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalRoots, inside } from "../security/path-utils.js";

export const LOCAL_FILE_MAX_BYTES = 512 * 1024 * 1024;

function decodePath(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function expandFilePath(value: unknown, home: string) {
  const input = String(value || "").trim();
  if (!input || input.length > 8192 || input.includes("\0")) throw new Error("Invalid file path");
  if (/^file:/i.test(input)) return fileURLToPath(input);
  if (/^sandbox:/i.test(input)) return decodePath(input.replace(/^sandbox:/i, ""));
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return resolve(home, decodePath(input.slice(2)));
  return decodePath(input);
}

interface LocalFileOptions {
  cwd?: string;
  home?: string;
  allowedRoots?: readonly string[];
  maxBytes?: number;
}

export function resolveLocalFile(
  input: unknown,
  {
    cwd = process.cwd(),
    home = process.env.HOME || process.cwd(),
    allowedRoots = [home],
    maxBytes = LOCAL_FILE_MAX_BYTES,
  }: LocalFileOptions = {},
) {
  const expanded = expandFilePath(input, home);
  const candidate = resolve(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
  const roots = canonicalRoots(allowedRoots);
  if (!roots.length) throw new Error("No file roots are available");

  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error("File not found");
  const path = realpathSync(candidate);
  if (!roots.some((root) => inside(path, root))) throw new Error("File is outside allowed roots");

  const size = statSync(path).size;
  if (size > maxBytes) throw new Error("File is too large");
  return { path, size, filename: basename(path) };
}
