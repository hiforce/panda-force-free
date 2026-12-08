import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportFree, isPublicSourcePath } from "../../scripts/release/export-free.mjs";
import { prepareUpdate } from "../../scripts/release/prepare-update.mjs";
import { git, assertReleasePath, inspectText, verifySnapshot } from "../../scripts/release/snapshot-lib.mjs";
const templates = [
  "README.md",
  "README-zh.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "Dockerfile",
  "docker-compose.yml",
  "docker-compose.build.yml",
  "docker-compose.documents.registry.yml",
  ".env.example",
  ".gitignore",
  ".dockerignore",
];
function commit(root: string) {
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "Synthetic fixture"]);
}
function repository(root: string) {
  mkdirSync(root, { recursive: true });
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Fixture"]);
  git(root, ["config", "user.email", "fixture@example.invalid"]);
}
test("filtered exports exclude private state and internal history; three-way updates preserve public edits", () => {
  const root = mkdtempSync(join(tmpdir(), "panda-snapshot-")),
    source = join(root, "source"),
    publicRepo = join(root, "public");
  try {
    repository(source);
    mkdirSync(join(source, "src"), { recursive: true });
    mkdirSync(join(source, "release/community"), { recursive: true });
    writeFileSync(join(source, "package.json"), '{"name":"panda-force"}');
    writeFileSync(join(source, "release/community/edition.json"), '{"schema":1,"version":"0.1.0"}');
    writeFileSync(join(source, "bun.lock"), '{"name":"panda-force"}');
    for (const name of templates) writeFileSync(join(source, "release/community", name), "Fixture document\n");
    writeFileSync(join(source, "src/example.js"), "export const a = 1;\n\n\n\nexport const b = 1;\n");
    for (const path of [".codex/state.json", ".claude/config.json", "docs/design/internal.txt"]) {
      mkdirSync(join(source, path, ".."), { recursive: true });
      writeFileSync(join(source, path), "Private fixture");
    }
    const stylesheets = ["workbench-chrome.css", "workbench-layout.css", "appearance.css"];
    mkdirSync(join(source, "public"), { recursive: true });
    for (const name of stylesheets) writeFileSync(join(source, "public", name), "body { color: #222; }");
    mkdirSync(join(source, "scripts/testing"), { recursive: true });
    mkdirSync(join(source, "tests/browser"), { recursive: true });
    const suite = "browser/fixture.e2e.mjs",
      internalSuite = "browser/unapproved.e2e.mjs";
    for (const path of [suite, internalSuite]) writeFileSync(join(source, "tests", path), "export {};\n");
    writeFileSync(
      join(source, "scripts/testing/suites.json"),
      JSON.stringify({
        browser: [suite, internalSuite],
        groups: { runtime: [suite, internalSuite] },
        live: [{ file: "live/unapproved.live.test.ts", requires: "A private fixture" }],
        tooling: [],
      }),
    );
    const approved = [
      ...stylesheets.map((name) => "public/" + name),
      "package.json",
      "bun.lock",
      "src/example.js",
      "scripts/testing/suites.json",
      "tests/" + suite,
      "release/community/public-files.json",
      "release/community/edition.json",
      ...templates.map((name) => "release/community/" + name),
      ...templates,
    ];
    writeFileSync(join(source, "release/community/public-files.json"), JSON.stringify(approved));
    writeFileSync(join(source, "src/proprietary.js"), "Private future feature");
    commit(source);
    const before = join(root, "before");
    exportFree({ source, destination: before });
    const first = verifySnapshot(before);
    for (const name of stylesheets) expect(readFileSync(join(before, "public", name), "utf8")).toContain("#222");
    expect(first.files.some((f) => /\.codex|\.claude|docs\/design|proprietary/.test(f.path))).toBe(false);
    expect(readFileSync(join(before, "package.json"), "utf8")).toContain("panda-force-free");
    expect(JSON.parse(readFileSync(join(before, "package.json"), "utf8")).version).toBe("0.1.0");
    expect(JSON.parse(readFileSync(join(before, "scripts/testing/suites.json"), "utf8"))).toEqual({
      browser: [suite],
      groups: { runtime: [suite] },
      live: [],
      tooling: [],
    });
    repository(publicRepo);
    cpSync(before, publicRepo, { recursive: true });
    commit(publicRepo);
    writeFileSync(join(publicRepo, "src/example.js"), "export const a = 1;\n\n\n\nexport const b = 2;\n");
    commit(publicRepo);
    writeFileSync(join(source, "src/example.js"), "export const a = 2;\n\n\n\nexport const b = 1;\n");
    commit(source);
    const after = join(root, "after");
    exportFree({ source, destination: after });
    const conflictRepo = join(root, "conflict");
    git(root, ["clone", "-q", publicRepo, conflictRepo]);
    git(conflictRepo, ["config", "user.name", "Fixture"]);
    git(conflictRepo, ["config", "user.email", "fixture@example.invalid"]);
    writeFileSync(join(conflictRepo, "src/example.js"), "export const a = 3;\n\n\n\nexport const b = 2;\n");
    commit(conflictRepo);
    expect(() =>
      prepareUpdate({ base: before, next: after, out: join(root, "conflict.patch"), repo: conflictRepo, apply: true }),
    ).toThrow();
    expect(git(conflictRepo, ["diff", "--name-only", "--diff-filter=U"], { encoding: "utf8" })).toContain(
      "src/example.js",
    );
    const result = prepareUpdate({
      base: before,
      next: after,
      out: join(root, "update.patch"),
      repo: publicRepo,
      apply: true,
    });
    expect(result.applied).toBe(true);
    const merged = readFileSync(join(publicRepo, "src/example.js"), "utf8");
    expect(merged).toContain("a = 2");
    expect(merged).toContain("b = 2");
    expect(git(publicRepo, ["rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim()).toBe("2");
    writeFileSync(join(after, "src/example.js"), "changed");
    expect(() => verifySnapshot(after)).toThrow("changed");
    expect(() => inspectText("src/config.js", Buffer.from(["-----BEGIN", "PRIVATE KEY-----"].join(" ")))).toThrow(
      "private key",
    );
    for (const path of [
      ".git/config",
      ".codex/state",
      ".claude/config",
      "src/.agents/private",
      "src/.aws/key",
      "../escape",
      "AGENTS.md",
    ])
      expect(() => assertReleasePath(path)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("public inventory rejects internal operations and retains portable deployment inputs", () => {
  for (const path of [
    "docs/internal/design.html",
    "scripts/internal/release.py",
    "tests/ops/release.py",
    "scripts/build/spark-cdn-source.ts",
    "deploy/panda-force/publish-oss.js",
    "tests/unit/spark-cdn-build.test.ts",
    "deployment.private.json",
  ]) {
    expect(isPublicSourcePath(path)).toBe(false);
    expect(() => assertReleasePath(path)).toThrow();
  }
  for (const path of [
    "public/gadget.css",
    "plugins/harness/qwen-code/plugin.json",
    "public/template-previews/journal-home.webp",
    "deploy/documents/executor/Dockerfile",
    "examples/gadget/demo/frontend.ts",
    "LICENSES/css-tokenizer-MIT.txt",
    "docker-compose.documents.registry.yml",
  ]) {
    expect(isPublicSourcePath(path)).toBe(true);
    expect(() => assertReleasePath(path)).not.toThrow();
  }
});
