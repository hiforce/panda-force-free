import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGitDiff, readGitHistory, readGitStatus } from "../../src/server/workspace/git.js";

function run(cwd: string, args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(String(result.stderr));
  return String(result.stdout);
}

const root = mkdtempSync(join(tmpdir(), "panda-force-git-"));
const repo = join(root, "repo");
mkdirSync(repo);
run(repo, ["init", "--initial-branch=main"]);
run(repo, ["config", "user.email", "test@example.com"]);
run(repo, ["config", "user.name", "Test"]);
writeFileSync(join(repo, "tracked.txt"), "one\n");
run(repo, ["add", "tracked.txt"]);
run(repo, ["commit", "-m", "initial commit"]);
writeFileSync(join(repo, "tracked.txt"), "one\ntwo\n");
writeFileSync(join(repo, "untracked.txt"), "new\n");
const outside = mkdtempSync(join(tmpdir(), "panda-force-git-outside-"));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("readGitStatus", () => {
  test("reports modified and untracked entries", async () => {
    const status = await readGitStatus(repo, [root]);
    const byPath = Object.fromEntries(status.entries.map((entry: any) => [entry.path, entry]));
    expect(byPath["tracked.txt"].worktreeStatus).toBe("M");
    expect(byPath["untracked.txt"].status).toBe("??");
  });

  test("rejects workspaces outside the allowed roots", async () => {
    await expect(readGitStatus(repo, [outside])).rejects.toThrow("outside allowed roots");
    await expect(readGitStatus(outside, [outside])).rejects.toThrow(); // not a repository
  });
});

describe("readGitDiff", () => {
  test("produces a head diff for a modified file", async () => {
    const diff = await readGitDiff(repo, "tracked.txt", { allowedRoots: [root], scope: "head" });
    expect(diff.diff).toContain("+two");
    expect(diff.path).toBe("tracked.txt");
  });

  test("synthesizes a diff for untracked files", async () => {
    const diff = await readGitDiff(repo, "untracked.txt", { allowedRoots: [root], scope: "working" });
    expect(diff.diff).toContain("+new");
  });

  test("validates path and scope and commit inputs", async () => {
    await expect(readGitDiff(repo, "../escape.txt", { allowedRoots: [root] })).rejects.toThrow("Invalid Git path");
    await expect(readGitDiff(repo, "/etc/passwd", { allowedRoots: [root] })).rejects.toThrow("Invalid Git path");
    await expect(readGitDiff(repo, ".git/config", { allowedRoots: [root] })).rejects.toThrow("Invalid Git path");
    await expect(readGitDiff(repo, "tracked.txt", { allowedRoots: [root], scope: "bogus" })).rejects.toThrow(
      "Invalid Git diff scope",
    );
    await expect(
      readGitDiff(repo, "tracked.txt", { allowedRoots: [root], scope: "commit", commit: "xyz" }),
    ).rejects.toThrow("Invalid Git commit");
  });
});

describe("readGitHistory", () => {
  test("lists commits for a tracked file with clamped limits", async () => {
    const history = await readGitHistory(repo, "tracked.txt", { allowedRoots: [root], limit: 10 });
    expect(history.items.length).toBe(1);
    expect(history.items[0].subject).toBe("initial commit");
    expect(history.items[0].author).toBe("Test");
  });
});
