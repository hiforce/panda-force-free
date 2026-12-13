import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { readWorkspaceContext } from "../../src/server/workspace/context.js";

describe("workspace composer context", () => {
  test("reports the selected folder, local environment, and current git branch", async () => {
    const root = mkdtempSync(join(tmpdir(), "panda-force-context-"));
    try {
      const repo = join(root, "sample-project");
      mkdirSync(repo);
      execFileSync("git", ["init", "-b", "feature/composer"], { cwd: repo, stdio: "ignore" });
      expect(await readWorkspaceContext(repo, [root])).toEqual({
        cwd: repo,
        project: "sample-project",
        environment: "Local",
        branch: "feature/composer",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("falls back cleanly outside a git repository and rejects escaped paths", async () => {
    const root = mkdtempSync(join(tmpdir(), "panda-force-context-"));
    try {
      expect(await readWorkspaceContext(root, [root])).toEqual({
        cwd: root,
        project: root.split("/").at(-1),
        environment: "Local",
        branch: "No branch",
      });
      await expect(readWorkspaceContext("/private/tmp", [root])).rejects.toThrow("outside allowed roots");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
