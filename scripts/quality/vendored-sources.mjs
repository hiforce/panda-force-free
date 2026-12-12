import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

// Exact executable distributions with reviewed output bytes. Vendor directories may also contain application code.
/** @type {Record<string, { sha256: string } | { provenance: string }>} */
const vendoredSources = {
  "server/creative/assets/vendor/css-tokenizer.js": {
    sha256: "69e03a19f84256eead43785c312aaf8c85c9a286dcf3250e049be11f794d4752",
  },
  "server/materials/vendor/pdf-parser.mjs": { provenance: "server/materials/vendor/provenance.json" },
};

/** @param {string} path */
export function isVendoredSource(path) {
  return Object.hasOwn(vendoredSources, path);
}

/**
 * @param {string} root
 * @param {string} file
 */
export function sourceRelativePath(root, file) {
  return relative(root, file).split(sep).join("/");
}

/**
 * @param {string} sourceRoot
 * @param {string} path
 */
function readRegularFile(sourceRoot, path) {
  const file = resolve(sourceRoot, path);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error("Expected a regular file: " + path);
  return readFileSync(file);
}

/**
 * Verify the installed distributions without importing them or fetching upstream packages.
 * @param {string} sourceRoot
 */
export function inspectVendoredSources(sourceRoot) {
  return Object.entries(vendoredSources).flatMap(([path, lock]) => {
    try {
      const expected =
        "provenance" in lock
          ? JSON.parse(readRegularFile(sourceRoot, lock.provenance).toString("utf8"))?.sha256
          : lock.sha256;
      if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))
        return [{ path, reason: "Missing or invalid reviewed SHA-256" }];
      const actual = createHash("sha256").update(readRegularFile(sourceRoot, path)).digest("hex");
      return actual === expected ? [] : [{ path, reason: "Vendored source differs from its reviewed SHA-256" }];
    } catch {
      return [{ path, reason: "Cannot read vendored source or provenance as regular files" }];
    }
  });
}
