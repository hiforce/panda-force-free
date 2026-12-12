import { spawnSync } from "node:child_process";

/**
 * Check working-tree changes and unpublished commits against the locally known integration branch.
 * @param {string} label
 */
export function trustedQualityReferences(label) {
  const index = process.argv.indexOf("--baseline-ref");
  const configured = process.env.PANDA_QUALITY_BASELINE_REF;
  const required = index >= 0 || configured !== undefined;
  const reference = index >= 0 ? process.argv[index + 1] : (configured ?? "HEAD");
  if (!reference || reference.startsWith("-")) {
    throw new Error(`An explicit ${label} baseline requires a trusted Git reference`);
  }
  const references = new Set([reference]);
  if (!required) {
    for (const branch of ["refs/remotes/origin/master", "refs/remotes/origin/main"]) {
      const base = spawnSync("git", ["merge-base", "HEAD", branch], { encoding: "utf8" });
      if (base.status !== 0) continue;
      references.add(base.stdout.trim());
      break;
    }
  }
  return { references, required };
}
