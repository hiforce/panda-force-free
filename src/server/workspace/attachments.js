// @ts-check

import { rasterImageType } from "../security/raster-image.js";
import { readRequestBytes, RequestBodyError } from "../security/request-bytes.js";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { ATTACHMENT_MAX_BYTES } from "../../shared/harness/attachments.js";
export { ATTACHMENT_MAX_BYTES };
const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

/** @param {import("node:http").IncomingMessage} request @param {string} root @param {string | null} originalName @param {import("./attachment-types.js").AttachmentStorage | null} storage */
export async function saveAttachment(request, root, originalName, storage = null) {
  const name = basename(String(originalName || "").replaceAll("\\", "/"))
    // eslint-disable-next-line no-control-regex -- Reject control bytes at this security boundary.
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  if (!name || name === "." || name === ".." || Buffer.byteLength(name) > 240)
    throw new Error("Invalid attachment filename");
  let bytes;
  try {
    bytes = await readRequestBytes(request, ATTACHMENT_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError && error.status === 413)
      throw Object.assign(new Error("Each attachment must be 25 MiB or smaller"), { status: 413 });
    throw error;
  }
  const size = bytes.length;
  if (!size) throw new Error("Cannot upload an empty file");
  const detected = rasterImageType(bytes),
    expected = imageTypes.get(extname(name).toLowerCase());
  if (expected && !detected) throw new Error("Image content does not match its file type");
  const id = randomUUID();
  const attachment = {
    id,
    name,
    size,
    kind: detected ? "image" : "file",
    contentType: detected || "application/octet-stream",
    status: "ready",
  };
  if (storage) return { ...attachment, ...(await storage.put(bytes, attachment)) };
  const directory = join(root, id),
    path = join(directory, name);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  // Classify validated image bytes even when a clipboard filename has no suffix.
  return { ...attachment, path };
}
