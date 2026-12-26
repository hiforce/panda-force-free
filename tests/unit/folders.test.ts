import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFolders, resolveBrowsePath } from "../../src/server/workspace/folders.js";

describe("folder browser", () => {
  test("lists only visible directories in stable order", async () => {
    const root = mkdtempSync(join(tmpdir(), "panda-force-folders-"));
    mkdirSync(join(root, "zeta"));
    mkdirSync(join(root, "Alpha"));
    mkdirSync(join(root, ".secret"));
    writeFileSync(join(root, "file.txt"), "x");
    expect((await listFolders(root)).folders.map((item) => item.name)).toEqual(["Alpha", "zeta"]);
  });

  test("allows browsing only under configured roots", async () => {
    const home = join(tmpdir(), "panda-force-home");
    expect(await resolveBrowsePath("~/projects", [home], home)).toBe(join(home, "projects"));
    await expect(resolveBrowsePath("/etc", [home], home)).rejects.toThrow("outside allowed roots");
  });

  test("returns parent only when parent is still allowed", async () => {
    const root = mkdtempSync(join(tmpdir(), "panda-force-parent-"));
    const child = join(root, "child");
    mkdirSync(child);
    expect((await listFolders(child, [root])).parent).toBe(root);
    expect((await listFolders(root, [root])).parent).toBeNull();
  });

  test("rejects a symbolic link that escapes an allowed root", async () => {
    const root = mkdtempSync(join(tmpdir(), "panda-force-symlink-root-"));
    const outside = mkdtempSync(join(tmpdir(), "panda-force-symlink-outside-"));
    const link = join(root, "outside");
    symlinkSync(outside, link);
    await expect(resolveBrowsePath(link, [root], root)).rejects.toThrow("outside allowed roots");
    await expect(listFolders(link, [root])).rejects.toThrow("outside allowed roots");
  });
});
