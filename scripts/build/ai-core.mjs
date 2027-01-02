import { execFileSync, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const version = "0.17.0";
const cwd = fileURLToPath(new URL("../../", import.meta.url));
const out = new URL("../../dist/ai-core/", import.meta.url);
// Fail before clearing a previous build when invoked directly from Node.
const bun = process.versions.bun ? process.execPath : "bun";
if (spawnSync(bun, ["--version"], { cwd, stdio: "ignore" }).status !== 0) {
  console.error("AI Core builds and release checks require Bun. Install Bun and add it to PATH.");
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
// The publishable build takes the same path as the consumer rehearsal.
const run = { cwd, stdio: /** @type {const} */ ("inherit") };
execFileSync(bun, ["run", "check:dependencies"], run);
execFileSync(process.execPath, ["node_modules/eslint/bin/eslint.js", "src/ai-core/**/*.ts"], run);
execFileSync(bun, ["test", "tests/unit/ai-core"], run);
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.ai-core.json"], {
  cwd,
  stdio: "inherit",
});
const manifest = {
  name: "pandaforce-community-core",
  private: true,
  version,
  type: "module",
  sideEffects: false,
  exports: {
    ".": { types: "./index.d.ts", import: "./index.js" },
    "./browser": { types: "./browser.d.ts", import: "./browser.js" },
  },
  files: ["**/*.js", "**/*.d.ts"],
};
writeFileSync(new URL("package.json", out), JSON.stringify(manifest, null, 2) + "\n");
