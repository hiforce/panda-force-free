import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
// Only the document adapter is exported. No host, account or network bridge.
const result = await Bun.build({
  entrypoints: ["src/client/documents/compact-entry.ts"],
  target: "browser",
  format: "iife",
  minify: true,
  metafile: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
if (!result.success || result.outputs.length !== 1) throw Error("compact document build failed");
const code = await result.outputs[0].text();
const digest = createHash("sha256").update(code).digest("base64");
const bytes = gzipSync(code).length;
if (bytes > 185000 || /<\/script/iu.test(code)) throw Error("Unexpected compact document bundle");
mkdirSync("dist/document-kit", { recursive: true });
writeFileSync("dist/document-kit/compact.json", JSON.stringify({ version: 1, digest, code }));
writeFileSync("dist/document-kit/inputs.json", JSON.stringify(Object.keys(result.metafile.inputs)));
console.log("Compact editor", digest, bytes, "gzip bytes");

// Keep upstream notices with the distributable even when the host is offline.
const roots = new Set(
  Object.keys(result.metafile.inputs)
    .filter((file) => file.startsWith("node_modules/"))
    .map((file) =>
      file
        .split("/")
        .slice(0, file.startsWith("node_modules/@") ? 3 : 2)
        .join("/"),
    ),
);
const licenses = new Map();
for (const path of [...roots].sort()) {
  const file = readdirSync(path).find((name) => /^LICENSE(\.|$)/i.test(name));
  if (!file) throw Error("Missing editor license: " + path);
  const text = readFileSync(path + "/" + file, "utf8").trim();
  const names = licenses.get(text) ?? [];
  names.push(path.slice("node_modules/".length));
  licenses.set(text, names);
}
writeFileSync(
  "dist/document-kit/NOTICE.txt",
  [...licenses].map(([text, names]) => names.join(", ") + "\n\n" + text).join("\n\n") + "\n",
);
