import { expect, test } from "bun:test";
import { RuntimeCreationSession } from "../../src/client/harness/settings-creation.js";
import type { RuntimeDraft } from "../../src/client/harness/settings-drafts.js";
import type { RuntimeCreationResult } from "../../src/shared/harness/runtime-creation.js";

test("a closed settings page cannot clear a pending request on a late rejection", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const records = new Map<string, string>();
  const scope = "a".repeat(64);
  const draft: RuntimeDraft = {
    name: "Fixture",
    profileId: "local",
    model: "",
    effort: "",
    enabled: true,
    botEnabled: false,
    makeDefault: false,
  };
  const rejected = Object.assign(new Error("Invalid input"), {
    harnessResponse: true,
    status: 400,
    code: "invalidInput",
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => records.set(key, value),
      removeItem: (key: string) => records.delete(key),
    },
  });
  try {
    const lifetime = new AbortController();
    const delayed = Promise.withResolvers<RuntimeCreationResult>();
    const old = new RuntimeCreationSession("owner", { create: () => delayed.promise }, (key) => key);
    const original = old.submit(draft, scope, lifetime.signal);
    const operationId = old.pending?.operationId;
    expect(operationId).toBeDefined();
    lifetime.abort();

    delayed.reject(rejected);
    await expect(original).rejects.toBe(rejected);

    const current = new RuntimeCreationSession(
      "owner",
      {
        async create() {
          throw rejected;
        },
      },
      (key) => key,
    );
    expect(current.pending?.operationId).toBe(operationId);
    await expect(current.submit(draft, scope, new AbortController().signal)).rejects.toBe(rejected);
    expect(current.pending).toBeUndefined();
    expect(records.size).toBe(0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("runtime registration reports approved connection sources and fences independent instance management", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { SQLiteHarnessMetadata } = await import("../../src/server/harness/storage/sqlite.js");
  const { HarnessRegistry } = await import("../../src/server/harness/registry.js");
  const root = await mkdtemp(join(tmpdir(), "panda-runtime-register-"));
  const metadata = new SQLiteHarnessMetadata(join(root, "runtime.sqlite"));
  try {
    const factory = {
      async create() {
        throw Error("Registration must not launch tools");
      },
    };
    const registry = new HarnessRegistry(metadata, [
      { id: "codex", kind: "codex", name: "Codex", deployment: "local", factory },
      { id: "qwen-host", kind: "qwen-code", name: "Qwen host", deployment: "local", hostSocket: true, factory },
      { id: "qwen-process", kind: "qwen-code", name: "Qwen process", deployment: "container", factory },
    ]);
    const admin = { owner: "owner", administrator: true };
    const member = { owner: "member", administrator: false };
    await registry.initialize();
    const catalog = await registry.catalog(admin);
    expect(catalog.profiles.map(({ id, connectionSource }) => [id, connectionSource])).toEqual([
      ["codex", "process"],
      ["qwen-host", "host"],
      ["qwen-process", "process"],
    ]);
    expect(catalog.profiles.every((profile) => !("factory" in profile) && !("hostSocket" in profile))).toBe(true);
    expect((await registry.catalog(member)).profiles).toEqual([]);
    const settings = {
      name: "Independent Qwen",
      profileId: "qwen-host",
      enabled: true,
      defaultModel: null,
      defaultEffort: null,
      access: "administrators" as const,
    };
    await expect(registry.configure(member, settings)).rejects.toMatchObject({ code: "forbidden" });
    await expect(registry.configure(admin, { ...settings, profileId: "unregistered" })).rejects.toMatchObject({
      code: "invalidInput",
    });
    const added = await registry.configure(admin, settings);
    const instance = added.runtimes.find((runtime) => runtime.name === settings.name)!;
    expect(instance.connectionSource).toBe("host");
    await expect(registry.setEnabled(admin, "codex", 1, false)).rejects.toMatchObject({ code: "conflict" });
    await expect(registry.setEnabled(member, instance.id, instance.revision, false)).rejects.toMatchObject({
      code: "forbidden",
    });
    const disabled = await registry.setEnabled(admin, instance.id, instance.revision, false);
    expect(disabled.runtimes.find((runtime) => runtime.id === instance.id)?.enabled).toBe(false);
    await expect(registry.require(admin, instance.id)).rejects.toMatchObject({ code: "notFound" });
    const enabled = await registry.setEnabled(admin, instance.id, instance.revision + 1, true);
    expect(enabled.runtimes.find((runtime) => runtime.id === instance.id)?.enabled).toBe(true);
    const removed = await registry.remove(admin, instance.id, instance.revision + 2);
    expect(removed.runtimes.some((runtime) => runtime.id === instance.id)).toBe(false);
    expect(removed.runtimes.some((runtime) => runtime.id === "qwen-host")).toBe(true);
  } finally {
    await metadata.close();
    await rm(root, { recursive: true, force: true });
  }
});
