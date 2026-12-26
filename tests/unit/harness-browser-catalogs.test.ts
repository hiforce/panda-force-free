import { runtimeModelCatalog, invalidateCreationRead } from "../../src/client/runtime-models/model-catalog.js";
import { expect, test } from "bun:test";
import { HarnessRuntimeCatalogs } from "../../src/client/harness/runtime-catalogs.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../src/shared/harness/contracts.js";

function runtime(revision: number, model?: string): HarnessRuntimeView {
  return {
    id: "runtime",
    name: "Fixture runtime",
    enabled: true,
    kind: "grok-build",
    profileId: "fixture",
    revision,
    defaultModel: model ?? null,
    defaultEffort: null,
    access: "members",
    createdAt: 0,
    updatedAt: 0,
    deployment: "local",
    status: model ? "ready" : "unknown",
    isDefault: true,
    models: model ? [{ id: model, name: model, efforts: [] }] : [],
    capabilities: null,
  };
}

function catalog(revision: number): HarnessCatalog {
  return { revision, defaultRuntimeId: "runtime", runtimes: [runtime(revision)], profiles: [], canManage: false };
}

test("refresh replaces a creation catalog even when an older coalesced list is still in flight", async () => {
  const first = Promise.withResolvers<HarnessCatalog>(),
    second = Promise.withResolvers<HarnessCatalog>(),
    changes: number[] = [];
  let requests = 0;
  const source = { list: () => (requests++ ? second.promise : first.promise), discover: async () => runtime(2, "new") };
  const catalogs = new HarnessRuntimeCatalogs(
    { creation: source, conversation: source },
    (key) => key,
    (_, value) => changes.push(value.revision),
    () => {},
  );
  const old = catalogs.load("creation");
  expect(catalogs.load("creation")).toBe(old);
  catalogs.invalidate("creation");
  const current = catalogs.load("creation");
  second.resolve(catalog(2));
  await current;
  first.resolve(catalog(1));
  await old;
  expect(requests).toBe(2);
  expect(changes).toEqual([2]);
  expect(catalogs.read("creation")?.revision).toBe(2);
});

test("discovery does not cross scopes or overwrite a replaced configuration with the same revision", async () => {
  const pending = Promise.withResolvers<HarnessRuntimeView>(),
    models: string[] = [];
  let requests = 0;
  const source = {
    list: async () => catalog(1),
    discover: () => (requests++ ? Promise.resolve(runtime(1, "new")) : pending.promise),
  };
  const catalogs = new HarnessRuntimeCatalogs(
    { conversation: source, creation: { ...source, discover: async () => runtime(1, "creation") } },
    (key) => key,
    () => {},
    (_, value) => models.push(value.defaultModel!),
  );
  await Promise.all([catalogs.load("conversation"), catalogs.load("creation")]);
  const stale = catalogs.discover("conversation", "runtime").catch((error: unknown) => error);
  expect(catalogs.discovering()).toBe(true);
  expect((await catalogs.discover("creation", "runtime")).defaultModel).toBe("creation");
  catalogs.invalidate("conversation", true);
  expect(catalogs.discovering()).toBe(false);
  const discovered = await catalogs.discover("conversation", "runtime");
  expect(await catalogs.discover("conversation", "runtime")).toBe(discovered);
  pending.resolve(runtime(1, "stale"));
  expect(await stale).toEqual(new Error("harness.errorConflict"));
  expect(requests).toBe(2);
  expect(models).toEqual(["creation", "new"]);
  expect(catalogs.read("creation")?.runtimes[0]?.defaultModel).toBe("creation");
  expect(catalogs.read("conversation")?.runtimes[0]?.defaultModel).toBe("new");
});

test("independent creation controls share only current in-flight catalog reads", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const old = Promise.withResolvers<Response>();
  const fresh = Promise.withResolvers<Response>();
  const t = () => "";
  try {
    globalThis.fetch = Object.assign(
      async (path: RequestInfo | URL) => {
        calls.push(String(path));
        if (calls.length === 1) return old.promise;
        if (calls.length === 2) return fresh.promise;
        return Response.json(catalog(calls.length));
      },
      { preconnect: original.preconnect },
    );
    const picker = runtimeModelCatalog(t, "creation"),
      selection = runtimeModelCatalog(t, "creation");
    const initial = picker.list();
    expect(selection.list()).toBe(initial);
    invalidateCreationRead(t);
    const current = selection.list();
    old.resolve(Response.json(catalog(1)));
    await initial;
    expect(picker.list()).toBe(current);
    expect((await runtimeModelCatalog(t, true).list()).revision).toBe(3);
    fresh.resolve(Response.json(catalog(2)));
    expect((await current).revision).toBe(2);
    expect((await picker.list()).revision).toBe(4);
    expect(calls.map((path) => path.split("scope=")[1])).toEqual(["creation", "creation", "conversation", "creation"]);
  } finally {
    globalThis.fetch = original;
  }
});
