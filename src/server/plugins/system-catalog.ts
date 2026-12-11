import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../../shared/records.js";

const categories = {
  harness: "harness",
  executors: "executor",
  storage: "storage",
  connectors: "connector",
  remote: "remote",
} as const;
export type SystemPluginCategory = (typeof categories)[keyof typeof categories];
export interface SystemPluginDefinition {
  schemaVersion: 1;
  category: SystemPluginCategory;
  typeId: string;
  revision: number;
  adapterId: string;
  order: number;
  data: Readonly<Record<string, unknown>>;
}

const maximumEntries = 4096;
const maximumDefinitions = 256;
const maximumBytes = 128 * 1024;
const maximumDepth = 8;
const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const fields = ["schemaVersion", "category", "typeId", "revision", "adapterId", "order", "data"];

/** System manifests describe types; they cannot select a file to import or a process to launch. */
function parseDefinition(value: unknown, category: SystemPluginCategory): SystemPluginDefinition {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(value, key)) ||
    value.schemaVersion !== 1 ||
    value.category !== category ||
    typeof value.typeId !== "string" ||
    !identifier.test(value.typeId) ||
    typeof value.adapterId !== "string" ||
    !identifier.test(value.adapterId) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    typeof value.order !== "number" ||
    !Number.isSafeInteger(value.order) ||
    value.order < 0 ||
    value.order > 10000 ||
    !isRecord(value.data)
  )
    throw new Error("Invalid system plugin manifest");
  return {
    schemaVersion: 1,
    category,
    typeId: value.typeId,
    adapterId: value.adapterId,
    revision: value.revision,
    order: value.order,
    data: value.data,
  };
}

function freezeJson(value: unknown, depth = 0) {
  if (depth > 32) throw new Error("System plugin manifest data nesting exceeds limit");
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeJson(child, depth + 1);
    Object.freeze(value);
  }
}
export class SystemPluginCatalog {
  private readonly definitions: readonly SystemPluginDefinition[];
  private readonly active: readonly SystemPluginDefinition[];
  constructor(definitions: SystemPluginDefinition[]) {
    const identities = new Set<string>();
    for (const plugin of definitions) {
      const key = `${plugin.category}:${plugin.typeId}:${plugin.revision}`;
      if (identities.has(key)) throw new Error("Duplicate system plugin type: " + key);
      identities.add(key);
      freezeJson(plugin);
    }
    this.definitions = Object.freeze(
      [...definitions].sort(
        (a, b) =>
          a.category.localeCompare(b.category) ||
          a.order - b.order ||
          a.typeId.localeCompare(b.typeId) ||
          b.revision - a.revision,
      ),
    );
    const latest = new Map<string, SystemPluginDefinition>();
    for (const plugin of this.definitions) {
      const key = plugin.category + ":" + plugin.typeId;
      const existing = latest.get(key);
      if (!existing || plugin.revision > existing.revision) latest.set(key, plugin);
    }
    this.active = Object.freeze(
      [...latest.values()].sort(
        (a, b) => a.category.localeCompare(b.category) || a.order - b.order || a.typeId.localeCompare(b.typeId),
      ),
    );
  }
  list(category: SystemPluginCategory): readonly SystemPluginDefinition[] {
    return this.active.filter((plugin) => plugin.category === category);
  }
  revisions(category: SystemPluginCategory): readonly SystemPluginDefinition[] {
    return this.definitions.filter((plugin) => plugin.category === category);
  }
  require(category: SystemPluginCategory, typeId: string, revision?: number): SystemPluginDefinition {
    const pool = revision === undefined ? this.active : this.definitions;
    const definition = pool.find(
      (plugin) =>
        plugin.category === category &&
        plugin.typeId === typeId &&
        (revision === undefined || plugin.revision === revision),
    );
    if (!definition)
      throw new Error("Unregistered system plugin type: " + category + ":" + typeId + (revision ? `@${revision}` : ""));
    return definition;
  }
  /** Executable capabilities are bound only to native adapters supplied by trusted composition code. */
  bind<T>(
    category: SystemPluginCategory,
    adapters: ReadonlyMap<string, (definition: SystemPluginDefinition) => T>,
    include: (definition: SystemPluginDefinition) => boolean = () => true,
    options?: { includeRetained?: boolean },
  ): T[] {
    const source = options?.includeRetained ? this.revisions(category) : this.list(category);
    return source.filter(include).map((definition) => {
      const adapter = adapters.get(definition.adapterId);
      if (!adapter) throw new Error("Unsupported system plugin adapter: " + definition.adapterId);
      return adapter(definition);
    });
  }
}

export function discoverSystemPlugins(directory: string): SystemPluginCatalog {
  const root = resolve(directory);
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root)
    throw new Error("System plugin directory must be a real directory");
  let visited = 0;
  const definitions: SystemPluginDefinition[] = [];
  function scan(path: string, category: SystemPluginCategory, depth: number) {
    if (depth > maximumDepth) throw new Error("System plugin directory nesting exceeds limit");
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (++visited > maximumEntries) throw new Error("System plugin directory exceeds limit");
      if (entry.name.startsWith(".")) continue;
      const current = join(path, entry.name);
      const info = lstatSync(current);
      if (info.isSymbolicLink()) throw new Error("Symlink in system plugin directory");
      if (info.isDirectory()) scan(current, category, depth + 1);
      else if (entry.name === "plugin.json") {
        if (!info.isFile() || info.size > maximumBytes || definitions.length >= maximumDefinitions)
          throw new Error("Invalid system plugin manifest size or count");
        definitions.push(parseDefinition(JSON.parse(readFileSync(current, "utf8")), category));
      } else if (!info.isFile()) throw new Error("Unsupported file in system plugin directory");
    }
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (++visited > maximumEntries) throw new Error("System plugin directory exceeds limit");
    if (entry.name.startsWith(".")) continue;
    const current = join(root, entry.name);
    const info = lstatSync(current);
    if (info.isSymbolicLink()) throw new Error("Symlink in system plugin directory");
    if (!Object.hasOwn(categories, entry.name)) {
      if (info.isDirectory() || !info.isFile()) throw new Error("Unknown system plugin category: " + entry.name);
      continue;
    }
    if (!info.isDirectory()) throw new Error("Invalid system plugin category directory");
    scan(current, categories[entry.name as keyof typeof categories], 0);
  }
  return new SystemPluginCatalog(definitions);
}

let installed: SystemPluginCatalog | undefined;
/** Locate immutable installed definitions from either source or the bundled server, not its workspace. */
export function systemPluginCatalog() {
  if (installed) return installed;
  let path = import.meta.dir;
  for (let depth = 0; depth < 12; depth++) {
    if (existsSync(join(path, "package.json")) && existsSync(join(path, "plugins")))
      return (installed = discoverSystemPlugins(join(path, "plugins")));
    const parent = dirname(path);
    if (parent === path) break;
    path = parent;
  }
  throw new Error("Installed system plugin directory not found");
}
