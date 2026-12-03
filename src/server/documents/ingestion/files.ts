import { readBoundedFile } from "../../security/bounded-file.js";
import { DocumentError } from "../errors.js";

export function readSourceBytes(root: string, path: string, limit: number, singleLink = false): Promise<Buffer> {
  return readBoundedFile(root, path, limit, singleLink, DocumentError);
}

export async function readSourceText(root: string, path: string, limit: number): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readSourceBytes(root, path, limit);
  } catch (error) {
    if (error instanceof DocumentError && error.code === "assetTooLarge") throw new DocumentError("tooLarge", 413);
    throw error;
  }
  const value = bytes.toString("utf8");
  if (value.includes("\0") || value.includes("\ufffd")) throw new DocumentError("sourceUnavailable");
  return value;
}
