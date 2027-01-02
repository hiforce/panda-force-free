import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { isAllowedBrowserRpcMethod } from "../../src/server/auth/security.js";
import { EngineImages } from "../../src/server/workspace/engine-images.js";
import { createLocalImagePresenter } from "../../src/server/workspace/image-presentation.js";

const token = (url: string) => new URL(url, "http://local").searchParams.get("token")!;
test("native image capabilities retrieve engine-private bytes once and survive temporary source removal", async () => {
  expect(isAllowedBrowserRpcMethod("fs/readFile")).toBe(false);
  expect(isAllowedBrowserRpcMethod("fs/getMetadata")).toBe(false);
  const dir = await mkdtemp(join(tmpdir(), "engine-images-"));
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#126d78" } })
    .png()
    .toBuffer();
  let reads = 0,
    available = true;
  const read = async (method: string) => {
    if (!available) throw Error("Source removed");
    if (method === "fs/getMetadata") return { isFile: true, isSymlink: false };
    reads++;
    return { dataBase64: bytes.toString("base64") };
  };
  try {
    const cache = new EngineImages(dir, ["/engine/work"], read, Date.now, "fixture-signing-key");
    const url = cache.reference("/engine/work/preview.png", "view-1")!;
    expect(cache.reference("/etc/password.png", "other")).toBeNull();
    const issued = token(url);
    const results = await Promise.all([cache.image(issued), cache.image(issued)]);
    expect(results[0]!.bytes).toEqual(bytes);
    expect(reads).toBe(1);
    const thumbnail = await cache.image(issued, true);
    expect(thumbnail.type).toBe("image/webp");
    expect((await sharp(thumbnail.bytes).metadata()).width).toBe(120);
    available = false;
    const restarted = new EngineImages(dir, ["/engine/work"], read, Date.now, "fixture-signing-key");
    expect((await restarted.image(issued)).bytes).toEqual(bytes);
    expect((await restarted.image(token(restarted.reference("/engine/work/preview.png", "view-1")!))).bytes).toEqual(
      bytes,
    );
    await expect(cache.image(issued + "tampered")).rejects.toThrow();
    const original = { type: "imageView", id: "view-1", imagePaths: ["/engine/work/preview.png"] };
    const projected = createLocalImagePresenter({
      allowedRoots: [],
      engineReference: (path: unknown, id: unknown) => cache.reference(path, id),
    })(original);
    expect(projected.imagePaths[0]).toBe(url);
    expect(original.imagePaths[0]).toBe("/engine/work/preview.png");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("image capabilities reject non-images, symbolic links and expired references", async () => {
  const dir = await mkdtemp(join(tmpdir(), "engine-image-reject-"));
  let now = 1000;
  try {
    const bad = new EngineImages(
      dir,
      ["/engine"],
      async (method) =>
        method === "fs/getMetadata"
          ? { isFile: true, isSymlink: false }
          : { dataBase64: Buffer.from("private text").toString("base64") },
      () => now,
    );
    const url = token(bad.reference("/engine/secret.png", "view")!);
    await expect(bad.image(url)).rejects.toThrow("Unsupported image bytes");
    now = 8 * 86400000;
    await expect(bad.image(url)).rejects.toThrow("Expired");
    const symlink = new EngineImages(dir, ["/engine"], async () => ({ isFile: true, isSymlink: true }));
    await expect(symlink.image(token(symlink.reference("/engine/link.png", "view")!))).rejects.toThrow("unavailable");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("native file URLs and single-image events share the same scoped cache as path arrays", async () => {
  const cache = new EngineImages(
    "/unused",
    ["/tmp"],
    async () => {
      throw Error("unexpected read");
    },
    () => 1000,
  );
  const present = createLocalImagePresenter({
    allowedRoots: [],
    engineReference: (path, id) => cache.reference(path, id),
  });
  const item = { type: "imageView", id: "v", path: "file:///tmp/%E5%9B%BE%201.png" };
  const address = cache.reference("/tmp/图 1.png", "v");
  expect(address).toBeTruthy();
  const result = present(item);
  expect(result.path).toBe(address);
  expect(present(result)).toBe(result);
  expect(present({ type: "imageView", id: "v", imagePaths: [item.path] }).imagePaths).toEqual([address]);
  for (const path of [
    "file://other/tmp/a.png",
    "file:///tmp/%00.png",
    "file:///tmp/../other/a.png",
    "file:///tmp/%ZZ",
    "file:///tmp/a.png?q=1",
    "https://example.org/a.png",
  ])
    expect(cache.reference(path, "v")).toBeNull();
});

test("eight simultaneous views queue behind four readers, coalesce duplicates and recover from failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "image-burst-"));
  const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#abc" } })
    .png()
    .toBuffer();
  let active = 0,
    peak = 0,
    reads = 0;
  const cache = new EngineImages(dir, ["/tmp"], async (method, { path }) => {
    if (method === "fs/getMetadata") return { isFile: true, isSymlink: false, sizeBytes: bytes.length };
    reads++;
    peak = Math.max(peak, ++active);
    await Bun.sleep(8);
    active--;
    if (path === "/tmp/failure.png") throw Error("fixture failure");
    return { dataBase64: bytes.toString("base64") };
  });
  try {
    const ids = Array.from({ length: 8 }, (_, i) => token(cache.reference("/tmp/" + i + ".png", "v" + i)!));
    const failed = cache.image(token(cache.reference("/tmp/failure.png", "bad")!)).catch(() => null);
    const responses = await Promise.all([...ids, ...ids].map((id) => cache.image(id)));
    expect(await failed).toBeNull();
    expect(peak).toBe(4);
    expect(reads).toBe(9);
    expect(responses.every((r) => r.bytes.equals(bytes))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("completion captures a private preview before the first browser read without preloading history", async () => {
  const { createApplicationEngineImages } = await import("../../src/server/application/native-engine.js");
  const dir = await mkdtemp(join(tmpdir(), "image-capture-"));
  const bytes = await sharp({ create: { width: 12, height: 10, channels: 3, background: "#abc" } })
    .png()
    .toBuffer();
  const captured = Promise.withResolvers<void>();
  let available = true,
    reads = 0;
  const { engineImages, presentBrowserData } = createApplicationEngineImages(
    { stateRoot: dir, defaultCwd: dir, homeDir: dir, imageRoots: ["/private-engine"], allowExternalDirectories: false },
    { auth: { authState: { secret: "test" } } },
    async (method) => {
      if (!available) throw Error("removed");
      reads++;
      if (method === "fs/getMetadata") return { isFile: true, isSymlink: false, sizeBytes: bytes.length };
      captured.resolve();
      return { dataBase64: bytes.toString("base64") };
    },
  );
  try {
    const item = { id: "event-view", type: "imageView", path: "file:///private-engine/captured.png" };
    const history = presentBrowserData({ history: { turns: [{ items: [item] }] } });
    expect(reads).toBe(0);
    const live = presentBrowserData({ method: "item/completed", params: { item } });
    expect(live.params.item.path).toBe(history.history.turns[0].items[0].path);
    await captured.promise;
    available = false;
    expect((await engineImages.image(token(live.params.item.path))).bytes).toEqual(bytes);
    expect(reads).toBe(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
