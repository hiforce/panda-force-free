import ts from "typescript";
import { inspectArchitecture, reviewArchitecture, reviewBaselineChange } from "./architecture-ratchet.mjs";
import { describeArchitectureRules, inspectImportBoundaries } from "./architecture-rules.mjs";
import { clientSourceForBundle } from "../../src/shared/client-entrypoints.js";
import { inspectBackendStructure } from "./backend-structure.mjs";
import { trustedQualityReferences } from "./trusted-baseline.mjs";
import { inspectVendoredSources, sourceRelativePath } from "./vendored-sources.mjs";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";

const sourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:[cm]?js|jsx|tsx?|json)$/.test(path) ? [path] : [];
  });

function cycles(files, edges) {
  const graph = new Map(files.map((file) => [file, []]));
  for (const edge of edges) graph.get(edge.from)?.push(edge.to);
  const indices = new Map(),
    low = new Map(),
    active = new Set(),
    stack = [],
    result = [];
  let index = 0;
  function visit(file) {
    indices.set(file, index);
    low.set(file, index++);
    stack.push(file);
    active.add(file);
    for (const next of graph.get(file) || []) {
      if (!indices.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file), low.get(next)));
      } else if (active.has(next)) low.set(file, Math.min(low.get(file), indices.get(next)));
    }
    if (low.get(file) !== indices.get(file)) return;
    const component = [];
    let next;
    do {
      next = stack.pop();
      active.delete(next);
      component.push(next);
    } while (next !== file);
    if (component.length > 1 || (graph.get(file) || []).includes(file)) result.push(component.sort());
  }
  for (const file of files) if (!indices.has(file)) visit(file);
  return result;
}

export function inspectDependencies(sourceRoot = resolve("src")) {
  const files = sourceFiles(sourceRoot),
    known = new Set(files),
    edges = [],
    missing = [],
    unsupported = [],
    deploymentImports = [],
    explicitTypes = [],
    external = [],
    features = new Set();
  const names = new Map(files.map((file) => [file, sourceRelativePath(sourceRoot, file)]));
  const parsed = new Map();
  for (const file of files.filter((file) => !file.endsWith(".json"))) {
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    parsed.set(file, ast);
    if (ast.statements.some((node) => ts.isFunctionDeclaration(node) && node.name?.text.startsWith("assemble")))
      features.add(names.get(file));
  }
  function add(file, specifier, kind) {
    if (typeof specifier !== "string") {
      unsupported.push(names.get(file));
      return;
    }
    if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
      external.push({ from: names.get(file), specifier, kind });
      return;
    }
    let base;
    if (specifier.startsWith("/")) {
      const source = clientSourceForBundle(specifier);
      if (source) base = resolve(sourceRoot, source);
    } else {
      base = resolve(dirname(file), specifier);
    }
    const target =
      base && [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".d.ts")].find((path) => known.has(path));
    if (!target) {
      // Package metadata is a leaf outside src, not an executable dependency.
      if (base === resolve(sourceRoot, "../package.json") && existsSync(base)) return;
      missing.push({ from: names.get(file), specifier, kind });
      return;
    }
    edges.push({ from: names.get(file), to: names.get(target), kind: target.endsWith(".d.ts") ? "type" : kind });
  }
  for (const [file, ast] of parsed) {
    const declaration = file.endsWith(".d.ts");
    const path = names.get(file);
    function visit(node, inComment = false) {
      if (node.kind === ts.SyntaxKind.AnyKeyword && path !== "server/creative/assets/vendor/css-tokenizer.d.ts")
        explicitTypes.push({ path, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 });
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          const bindings = node.importClause?.namedBindings || node.exportClause;
          const specifiers =
            bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : null;
          const onlyTypes =
            declaration ||
            node.isTypeOnly ||
            node.importClause?.isTypeOnly ||
            (!node.importClause?.name && specifiers?.length > 0 && specifiers.every((entry) => entry.isTypeOnly));
          add(file, node.moduleSpecifier.text, onlyTypes ? "type" : "runtime");
        }
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        const value = node.moduleReference.expression;
        add(
          file,
          value && ts.isStringLiteral(value) ? value.text : null,
          declaration || node.isTypeOnly ? "type" : "runtime",
        );
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        add(file, node.argument.literal.text, "type");
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !inComment) {
        const value = node.arguments[0];
        // One explicit host extension boundary is deployment-owned, not a statically resolvable application edge.
        // Keep the exact call shape narrow; computed imports anywhere else still fail the source gate.
        if (
          names.get(file) === "server/gadget/module-loader.ts" &&
          ts.isPropertyAccessExpression(value) &&
          value.name.text === "href" &&
          ts.isCallExpression(value.expression) &&
          ts.isIdentifier(value.expression.expression) &&
          value.expression.expression.text === "pathToFileURL" &&
          value.expression.arguments.length === 1 &&
          ts.isIdentifier(value.expression.arguments[0]) &&
          value.expression.arguments[0].text === "path"
        )
          deploymentImports.push({ from: names.get(file), policy: "administrator-configured-absolute-file" });
        else add(file, ts.isStringLiteral(value) ? value.text : null, declaration ? "type" : "dynamic");
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        !inComment
      ) {
        const [value] = node.arguments;
        // Bun's built-in shim lacks continuation frames. This resolves a fixed
        // entry in the locked ws package and cannot select application source.
        if (
          names.get(file) === "server/engines/shared-websocket.ts" &&
          value?.getText(ast) === 'join(dirname(require.resolve("ws/package.json")), "lib/websocket.js")'
        )
          add(file, "ws/package.json", "runtime");
        else
          add(
            file,
            node.arguments.length === 1 && ts.isStringLiteral(value) ? value.text : null,
            declaration ? "type" : "runtime",
          );
      }
      ts.forEachChild(node, (child) => visit(child, inComment));
      for (const comment of node.jsDoc || []) visit(comment, true);
    }
    visit(ast);
  }
  const unique = [...new Map(edges.map((edge) => [edge.from + ":" + edge.to + ":" + edge.kind, edge])).values()];
  const modules = [...names.values()];
  const { violations, importExemptions } = inspectImportBoundaries(unique, external, modules, features);
  const runtime = unique.filter((edge) => edge.kind !== "type"),
    runtimeCycles = cycles(modules, runtime);
  return {
    structure: inspectBackendStructure(sourceRoot, files, parsed),
    architecture: inspectArchitecture(modules, unique, cycles),
    modules: modules.length,
    runtimeEdges: runtime.length,
    typeEdges: unique.length - runtime.length,
    runtimeCycles,
    typeCycles: cycles(modules, unique).filter(
      (component) => !runtimeCycles.some((cycle) => JSON.stringify(cycle) === JSON.stringify(component)),
    ),
    violations,
    importExemptions,
    missing,
    unsupportedDynamicImports: [...new Set(unsupported)],
    deploymentImports,
    explicitTypes,
    edges: unique,
  };
}

function priorBaseline(reference, required) {
  const run = (args) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const commit = run(["rev-parse", "--verify", "--end-of-options", reference + "^{commit}"]);
  if (commit.status !== 0) {
    if (required) throw new Error("Cannot resolve the required architecture baseline reference");
    return null;
  }
  const result = run(["show", commit.stdout.trim() + ":scripts/quality/architecture-baseline.json"]);
  if (result.status !== 0) {
    if (required) throw new Error("The required reference has no readable architecture baseline");
    return null;
  }
  return JSON.parse(result.stdout);
}

if (import.meta.main) {
  const sourceRoot = resolve("src");
  const vendorIntegrityIssues = inspectVendoredSources(sourceRoot);
  const result = { ...inspectDependencies(sourceRoot), vendorIntegrityIssues };
  const baseline = JSON.parse(readFileSync(new URL("./architecture-baseline.json", import.meta.url), "utf8"));
  const { references, required } = trustedQualityReferences("architecture");
  const architectureIssues = [
    ...[...references].flatMap((trusted) => {
      const previous = priorBaseline(trusted, required);
      return previous ? reviewBaselineChange(previous, baseline) : [];
    }),
    ...reviewArchitecture(result, baseline),
  ];
  const index = process.argv.indexOf("--report");
  if (index >= 0)
    writeFileSync(
      process.argv[index + 1],
      JSON.stringify({ ...result, architectureRules: describeArchitectureRules() }, null, 2) + "\n",
    );
  console.log(
    JSON.stringify(
      {
        ...result,
        edges: undefined,
        importExemptions: result.importExemptions.length,
        structure: {
          classes: result.structure.classes.length,
          functions: result.structure.functions.length,
          recordedExceptions: Object.keys(baseline.structure).length,
        },
        architecture: {
          recordedExceptions: baseline.dependencies.length,
          runtimeDomainCycles: result.architecture.runtimeComponents.map((component) => component.length),
          allDomainCycles: result.architecture.allComponents.map((component) => component.length),
          serverClientPaths: result.architecture.serverClientPaths,
          gadgetHostPaths: result.architecture.gadgetHostPaths,
          httpFeaturePaths: result.architecture.httpFeaturePaths,
          bridgeEnginePaths: result.architecture.bridgeEnginePaths,
          documentFeaturePaths: result.architecture.documentFeaturePaths,
          runtimeCrossFeaturePaths: result.architecture.runtimeCrossFeaturePaths,
          buildThemeHostPaths: result.architecture.buildThemeHostPaths,
          projectMemoryAdapterPaths: result.architecture.projectMemoryAdapterPaths,
          dependencyViolations: result.architecture.dependencyViolations,
          pathViolations: result.architecture.pathViolations,
        },
        architectureIssues,
        typeCycles: result.typeCycles.map((component) => ({ modules: component.length })),
      },
      null,
      2,
    ),
  );
  process.exitCode =
    vendorIntegrityIssues.length ||
    architectureIssues.length ||
    result.architecture.pathViolations.length ||
    result.runtimeCycles.length ||
    result.typeCycles.length ||
    result.violations.length ||
    result.missing.length ||
    result.unsupportedDynamicImports.length ||
    result.explicitTypes.length
      ? 1
      : 0;
}
