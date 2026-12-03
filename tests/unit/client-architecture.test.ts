import { describe, expect, test } from "bun:test";
import { parse } from "acorn";
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { STATE_CONTRACTS } from "../../src/client/application/state-contracts.js";
import { inspectDependencies } from "../../scripts/quality/dependencies.mjs";
const root = resolve(import.meta.dir, "../../src/client");
const startupAssembly = [
  "composition/application.ts",
  "composition/conversation-interaction.ts",
  "composition/workspace-lifecycle.ts",
  "composition/workspace-chrome.ts",
];

function walkStartupAssembly(visit: (node: ts.Node) => void) {
  function walkSource(node: ts.Node) {
    visit(node);
    ts.forEachChild(node, walkSource);
  }
  for (const relativePath of startupAssembly) {
    const file = resolve(root, relativePath);
    walkSource(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  }
}

function callName(callee: ts.Expression) {
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

const files = ["application", "composition"].flatMap((area) => {
  const folder = resolve(root, area);
  return readdirSync(folder)
    .filter((file) => file.endsWith(".js") && file !== "app.js")
    .map((file) => resolve(folder, file));
});
const ast = (file) => parse(readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "module" });

function typedAssemblyInterfaces() {
  const factories = ["application", "composition"].flatMap((area) => {
    const folder = resolve(root, area);
    return readdirSync(folder)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
      .map((file) => resolve(folder, file));
  });
  const project = resolve(root, "../..");
  const { config } = ts.readConfigFile(resolve(project, "tsconfig.strict.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, project);
  const program = ts.createProgram(factories, options);
  const checker = program.getTypeChecker();
  const interfaces = new Map<string, Set<string>>();
  for (const file of factories) {
    for (const node of program.getSourceFile(file)!.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.name?.text.startsWith("assemble")) continue;
      if (!node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
      const name = node.name.text.slice("assemble".length);
      const signature = checker.getSignatureFromDeclaration(node)!;
      const members = checker.getPropertiesOfType(checker.getReturnTypeOfSignature(signature));
      interfaces.set(name[0].toLowerCase() + name.slice(1), new Set(members.map(({ name }) => name)));
    }
  }
  return interfaces;
}

test("application decisions use branded dialogs instead of browser-native prompts", () => {
  const violations = [];
  function inspect(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = resolve(directory, entry.name);
      if (entry.isDirectory()) inspect(file);
      else if (entry.name.endsWith(".js"))
        walk(ast(file), (node) => {
          if (node.type !== "CallExpression") return;
          const callee = node.callee;
          const name =
            callee.type === "Identifier"
              ? callee.name
              : ["window", "globalThis"].includes(callee.object?.name)
                ? callee.property?.name || callee.property?.value
                : null;
          if (["alert", "confirm", "prompt"].includes(name)) violations.push(relative(root, file) + ": " + name);
        });
    }
  }
  inspect(root);
  expect(violations).toEqual([]);
});
function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (node.type) visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((n) => walk(n, visit));
    else if (value && typeof value === "object") walk(value, visit);
  }
}
describe("client module boundaries", () => {
  test("the entry delegates startup and the composition root has no native RPC or DOM event logic", () => {
    const entry = ast(resolve(root, "composition/app.js"));
    expect(entry.body.map((n) => n.type)).toEqual(["ImportDeclaration", "ExpressionStatement"]);
    const violations = [];
    walkStartupAssembly((node) => {
      if (!ts.isCallExpression(node)) return;
      const name = callName(node.expression);
      if (name && ["rpc", "fetch", "querySelector", "addEventListener"].includes(name)) violations.push(name);
    });
    expect(violations).toEqual([]);
  });
  test("feature files stay bounded and do not import the entry or composition root", () => {
    for (const file of files) {
      expect(readFileSync(file, "utf8").split("\n").length).toBeLessThanOrEqual(500);
      for (const node of ast(file).body.filter((n) => n.type === "ImportDeclaration"))
        expect(
          ["composition/app.js", "composition/application.js", "composition/application.ts"].map((file) =>
            resolve(root, file),
          ),
        ).not.toContain(resolve(dirname(file), node.source.value));
    }
  });
  test("local client imports form an acyclic graph", () => {
    const graph = inspectDependencies(resolve(root, ".."));
    expect(graph.runtimeCycles).toEqual([]);
    expect(graph.typeCycles).toEqual([]);
    expect(graph.missing).toEqual([]);
    expect(graph.edges.filter((edge) => edge.from.startsWith("client/")).length).toBeGreaterThan(50);
  });
  test("peers cannot write each other's private state and session replacements use the write boundary", () => {
    const violations = [];
    for (const file of files)
      walk(ast(file), (node) => {
        const target =
          node.type === "AssignmentExpression" ? node.left : node.type === "UpdateExpression" ? node.argument : null;
        if (target?.type !== "MemberExpression") return;
        if (target.object.type === "Identifier" && target.object.name.endsWith("Port"))
          violations.push(relative(root, file) + ": cross-controller write");
        if (
          !file.endsWith("session-state.js") &&
          target.object.name === "state" &&
          ["active", "threads"].includes(target.property.name)
        )
          violations.push(relative(root, file) + ": session replacement");
      });
    expect(violations).toEqual([]);
  });
});

function assembledMembers(file, factory) {
  const result = factory.body.body.at(-1);
  expect(result.type).toBe("ReturnStatement");
  if (result.argument.type === "ObjectExpression") return result.argument.properties.map((p) => p.key.name);
  expect(result.argument.type).toBe("CallExpression");
  const name = result.argument.callee.name;
  const binding = ast(file).body.find(
    (node) => node.type === "ImportDeclaration" && node.specifiers.some((binding) => binding.local.name === name),
  );
  expect(binding).toBeDefined();
  const imported = binding.specifiers.find((binding) => binding.local.name === name);
  const target = resolve(dirname(file), binding.source.value);
  const declaration = ast(target).body.find(
    (node) => node.type === "ExportNamedDeclaration" && node.declaration?.id?.name === imported.imported.name,
  ).declaration;
  return assembledMembers(target, declaration);
}

test("every declared peer member exists on the assembled feature interface", () => {
  const interfaces = typedAssemblyInterfaces(),
    factories = [];
  for (const file of files)
    for (const node of ast(file).body) {
      const fn = node.type === "ExportNamedDeclaration" ? node.declaration : null;
      if (fn?.type !== "FunctionDeclaration" || !fn.id.name.startsWith("assemble")) continue;
      const name = fn.id.name.slice("assemble".length),
        key = name[0].toLowerCase() + name.slice(1);
      interfaces.set(key, new Set(assembledMembers(file, fn)));
      factories.push({ file, fn });
    }
  const missing = [];
  for (const { file, fn } of factories)
    walk(fn, (node) => {
      if (
        node.type !== "MemberExpression" ||
        node.computed ||
        node.object.type !== "Identifier" ||
        !node.object.name.endsWith("Port")
      )
        return;
      const owner = node.object.name.slice(0, -4);
      if (!interfaces.get(owner)?.has(node.property.name))
        missing.push(relative(root, file) + ": " + node.object.name + "." + node.property.name);
    });
  expect(missing).toEqual([]);
}, 20000);

test("features have no reciprocal port dependencies", () => {
  const dependencies = new Map<string, Set<string>>();
  for (const file of files)
    for (const node of ast(file).body) {
      const fn = node.declaration;
      if (fn?.type !== "FunctionDeclaration" || !fn.id.name.startsWith("assemble")) continue;
      const label = fn.id.name.slice(8),
        owner = label[0].toLowerCase() + label.slice(1);
      const peers = new Set<string>();
      dependencies.set(owner, peers);
      walk(fn, (member) => {
        if (
          member.type === "MemberExpression" &&
          member.object.type === "Identifier" &&
          member.object.name.endsWith("Port")
        )
          peers.add(member.object.name.slice(0, -4));
      });
      if (owner !== "environment") expect(STATE_CONTRACTS[owner]).toBeDefined();
    }
  const pairs: string[] = [];
  for (const [owner, peers] of dependencies)
    for (const peer of peers) if (owner < peer && dependencies.get(peer)?.has(owner)) pairs.push(owner + ":" + peer);
  expect(pairs.sort()).toEqual([]);
});

function assemblyInputs(factory) {
  const pattern = factory.params[0];
  const fields = (node) => (node?.properties ?? []).map((item) => item.key?.name ?? item.key?.value);
  if (pattern.type === "ObjectPattern") return fields(pattern);
  const capabilities = [];
  walk(factory.body, (node) => {
    if (node.type === "VariableDeclarator" && node.init?.name === pattern.name) {
      capabilities.push(...fields(node.id));
    }
    if (node.type === "MemberExpression" && node.object.name === pattern.name) {
      capabilities.push(node.property.name ?? node.property.value);
    }
  });
  return capabilities;
}

test("assembly grant checks include member access and local options destructuring", () => {
  const fixture = parse(
    "function assembleView(options) { const { t, stateDomains: grants } = options; options.state; }",
    {
      ecmaVersion: "latest",
    },
  ).body[0];
  expect(assemblyInputs(fixture)).toEqual(["t", "stateDomains", "state"]);
});

test("features receive named services and state access matches explicit grants", () => {
  walkStartupAssembly((node) => {
    if (ts.isSpreadAssignment(node) || ts.isSpreadElement(node))
      throw Error("Composition must inject named capabilities");
    if (ts.isNewExpression(node) && callName(node.expression) === "Proxy")
      throw Error("Composition must inject initialized services and explicitly deferred actions");
  });
  for (const file of files)
    for (const node of ast(file).body) {
      const fn = node.declaration;
      if (
        fn?.type !== "FunctionDeclaration" ||
        !fn.id.name.startsWith("assemble") ||
        fn.id.name === "assembleEnvironment"
      )
        continue;
      const label = fn.id.name.slice(8),
        owner = label[0].toLowerCase() + label.slice(1);
      walk(fn, (member) => {
        if (member.type !== "MemberExpression" || member.computed || member.object.name !== "state") return;
        expect(STATE_CONTRACTS[owner].read).toContain(member.property.name);
        if (owner !== "diagnostics" && member.property.name === "stateDomains")
          throw Error("Privileged diagnostic access leaked");
      });
      if (owner !== "diagnostics") expect(assemblyInputs(fn)).not.toContain("stateDomains");
    }
});
