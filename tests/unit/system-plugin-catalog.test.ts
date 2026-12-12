import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discoverSystemPlugins,
  SystemPluginCatalog,
  systemPluginCatalog,
} from "../../src/server/plugins/system-catalog.js";
import { installedHarnessTypes, installedHarnessType } from "../../src/server/plugins/harness-types.js";
import {
  bindHarnessProfileProviders,
  type HarnessProfileContext,
  type HarnessProfileProvider,
} from "../../src/server/harness/profile-provider.js";
import { harnessProfileProviders } from "../../src/server/harness/profile-providers.js";
import { installedStorageTypes } from "../../src/server/plugins/storage-types.js";
import { apiMediaPresets } from "../../src/server/creation/integration/media-executors/presets.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temporary() {
  const root = mkdtempSync(join(tmpdir(), "panda-system-plugin-"));
  roots.push(root);
  return root;
}
function manifest(root: string, directory: string, input: Record<string, unknown> = {}) {
  const dir = join(root, ...directory.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({
      schemaVersion: 1,
      category: "connector",
      typeId: "fixture-git",
      revision: 1,
      adapterId: "fixture-adapter",
      order: 1,
      data: { fields: ["name"] },
      ...input,
    }),
  );
}

test("recursively discovers definitions deterministically and binds only registered native adapter IDs", () => {
  const root = temporary();
  manifest(root, "connectors/one/internal");
  manifest(root, "connectors/two", { order: 0, typeId: "fixture-other" });
  const catalog = discoverSystemPlugins(root);
  expect(catalog.list("connector").map((item) => item.typeId)).toEqual(["fixture-other", "fixture-git"]);
  expect(catalog.bind("connector", new Map([["fixture-adapter", (item) => item.typeId]]))).toEqual([
    "fixture-other",
    "fixture-git",
  ]);
  expect(Object.isFrozen(catalog.require("connector", "fixture-git").data)).toBe(true);
  expect(() => catalog.bind("connector", new Map())).toThrow("Unsupported system plugin adapter");
});
test("fails closed for duplicate, cross-category and executable manifest fields", () => {
  const root = temporary();
  manifest(root, "connectors/a");
  manifest(root, "connectors/b");
  expect(() => discoverSystemPlugins(root)).toThrow("Duplicate system plugin type");
  rmSync(join(root, "connectors/b"), { recursive: true });
  manifest(root, "connectors/b", { typeId: "different", entry: "/bin/sh" });
  expect(() => discoverSystemPlugins(root)).toThrow("Invalid system plugin manifest");
  rmSync(join(root, "connectors/b"), { recursive: true });
  manifest(root, "storage/a");
  expect(() => discoverSystemPlugins(root)).toThrow("Invalid system plugin manifest");
});
test("never follows symlinks in the installed plugin tree", () => {
  const root = temporary(),
    outside = temporary();
  manifest(outside, "connectors/a");
  symlinkSync(join(outside, "connectors"), join(root, "connectors"));
  expect(() => discoverSystemPlugins(root)).toThrow("Symlink");
});
test("installed definitions preserve executor and storage identities and valid native Harness kinds", () => {
  const catalog = systemPluginCatalog();
  expect(
    catalog
      .list("executor")
      .filter(({ adapterId }) => adapterId === "media-api")
      .map(({ typeId }) => typeId),
  ).toEqual(apiMediaPresets.map(({ id }) => id));
  expect(apiMediaPresets).toHaveLength(14);
  expect(catalog.require("executor", "installed-cli").adapterId).toBe("media-cli");
  expect(installedStorageTypes().map(({ id }) => id)).toEqual(["s3", "oss", "google-drive"]);
  expect(installedStorageTypes().find(({ id }) => id === "oss")).toMatchObject({
    id: "oss",
    adapter: "object-s3",
    label: "storageConnections.aliyunOss",
    icon: "cloud",
    defaultEndpoint: "https://s3.oss-{region}.aliyuncs.com",
    allowPathStyle: false,
    capabilities: ["direct-registration", "browse", "download", "object-read-write", "credential-rotation"],
    registration: {
      mode: "object-s3",
      defaultEndpoint: "https://s3.oss-{region}.aliyuncs.com",
      allowPathStyle: false,
      regionPlaceholder: "cn-hangzhou",
      endpointPlaceholder: "https://s3.oss-cn-hangzhou.aliyuncs.com",
    },
  });
  expect(installedHarnessTypes().map(({ kind }) => kind)).toEqual([
    "codex",
    "grok-build",
    "zcode",
    "antigravity",
    "claude-code",
    "minimax-code",
    "qwen-code",
  ]);
  expect(installedHarnessType("qwen-code", "host").protocol).toBe("acp/1");
  expect(() => installedHarnessType("qwen-code", "remote")).toThrow();
  expect(catalog.list("remote")).toEqual([]);
});

test("binds reviewed Harness profile providers by manifest identity and fails closed on invalid registration", () => {
  const catalog = systemPluginCatalog();
  const context = {
    stateRoot: "/fixture/state",
    env: { PANDA_FORCE_APP_SERVER_MODE: "isolated" },
  } as HarnessProfileContext;
  const bound = bindHarnessProfileProviders(catalog, harnessProfileProviders, context);
  expect(bound.map(({ kind }) => kind)).toEqual(installedHarnessTypes().map(({ kind }) => kind));
  expect(bound.every(({ hostProfile }) => typeof hostProfile === "function")).toBe(true);

  const codex = catalog.require("harness", "codex");
  const qwen = catalog.require("harness", "qwen-code");
  const providers: HarnessProfileProvider[] = [
    { kind: "qwen-code", register: () => ({ lateProfiles: () => [] }) },
    { kind: "codex", register: () => ({ initialProfiles: () => [] }) },
  ];
  const subset = new SystemPluginCatalog([qwen, codex]);
  expect(bindHarnessProfileProviders(subset, providers, context).map(({ kind }) => kind)).toEqual([
    "codex",
    "qwen-code",
  ]);
  expect(() => bindHarnessProfileProviders(subset, [...providers, providers[0]!], context)).toThrow();
  expect(() => bindHarnessProfileProviders(new SystemPluginCatalog([codex]), providers, context)).toThrow();
  expect(() =>
    bindHarnessProfileProviders(
      new SystemPluginCatalog([{ ...codex, adapterId: "unreviewed" }, qwen]),
      providers,
      context,
    ),
  ).toThrow("Unsupported system plugin adapter");
  expect(() =>
    bindHarnessProfileProviders(
      new SystemPluginCatalog([{ ...codex, adapterId: "qwen-code" }]),
      [providers[0]!],
      context,
    ),
  ).toThrow();
});
