import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { creativeImportKind, creativeKindMatchesName } from "../../shared/creative/file-types.js";
import { CREATIVE_ASSET_LIMITS } from "../../shared/creative/assets.js";
import { readBoundedFile } from "../security/bounded-file.js";
import { DocumentError } from "../../shared/documents/errors.js";

function outputFilename(name: string) {
  const kind = creativeImportKind(name);
  return (
    !!name &&
    name.length <= 200 &&
    !name.startsWith(".") &&
    name === basename(name) &&
    !/[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(name) &&
    kind !== "file" &&
    creativeKindMatchesName(kind, name)
  );
}

/** Native file tools can write a finished leaf only in the task's already isolated working directory. */
export async function allowsNativeOutputWrite(cwd: string, requested: unknown) {
  if (typeof requested !== "string" || !requested) return false;
  const path = resolve(cwd, requested);
  if (dirname(path) !== cwd || !outputFilename(basename(path))) return false;
  try {
    const current = await lstat(path);
    return current.isFile() && current.nlink === 1;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** The run's workspace grants access to one finished file, never a model-supplied path. */
export async function nativeOutputReader(cwd: string) {
  const root = await realpath(cwd),
    identity = await lstat(root);
  return async (name: string) => {
    if (!outputFilename(name)) throw new HarnessError("invalidInput");
    const verify = async () => {
      const current = await lstat(root);
      if (
        !current.isDirectory() ||
        current.dev !== identity.dev ||
        current.ino !== identity.ino ||
        (await realpath(root)) !== root
      )
        throw new HarnessError("workspaceUnavailable", 409);
    };
    await verify();
    const bytes = await readBoundedFile(root, name, CREATIVE_ASSET_LIMITS.sourceBytes, true, DocumentError);
    await verify();
    return bytes;
  };
}
