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

/**
 * @param {string} directory
 * @returns {string[]}
 */
const sourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:[cm]?js|jsx|tsx?|json)$/.test(path) ? [path] : [];
  });

/**
 * @param {readonly string[]} files
 * @param {readonly { from: string; to: string }[]} edges
 * @returns {string[][]}
 */
function cycles(files, edges) {
  /** @type {Map<string, string[]>} */
  const graph = new Map(files.map((file) => [file, []]));
  for (const edge of edges) graph.get(edge.from)?.push(edge.to);
  /** @type {Map<string, number>} */
  const indices = new Map();
  /** @type {Map<string, number>} */
  const low = new Map();
  /** @type {Set<string>} */
  const active = new Set();
  /** @type {string[]} */
  const stack = [];
  /** @type {string[][]} */
  const result = [];
  let index = 0;
  /** @param {string} file */
  function visit(file) {
    indices.set(file, index);
    low.set(file, index++);
    stack.push(file);
    active.add(file);
    for (const next of graph.get(file) || []) {
      if (!indices.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file) ?? 0, low.get(next) ?? 0));
      } else if (active.has(next)) low.set(file, Math.min(low.get(file) ?? 0, indices.get(next) ?? 0));
    }
    if (low.get(file) !== indices.get(file)) return;
    /** @type {string[]} */
    const component = [];
    /** @type {string | undefined} */
    let next;
    do {
      next = stack.pop();
      if (next === undefined) break;
      active.delete(next);
      component.push(next);
    } while (next !== file);
    if (component.length > 1 || (graph.get(file) || []).includes(file)) result.push(component.sort());
  }
  for (const file of files) if (!indices.has(file)) visit(file);
  return result;
}

/** @param {string} [sourceRoot] */
export function inspectDependencies(sourceRoot = resolve("src")) {
  const files = sourceFiles(sourceRoot);
  const known = new Set(files);
  /** @type {{ from: string; to: string; kind: string }[]} */
  const edges = [];
  /** @type {{ from: string; specifier: string; kind: string }[]} */
  const missing = [];
  /** @type {string[]} */
  const unsupported = [];
  /** @type {{ from: string; policy: string }[]} */
  const deploymentImports = [];
  /** @type {{ path: string; line: number }[]} */
  const explicitTypes = [];
  /** @type {{ from: string; specifier: string; kind: string }[]} */
  const external = [];
  /** @type {Set<string>} */
  const features = new Set();
  const names = new Map(files.map((file) => [file, sourceRelativePath(sourceRoot, file)]));
  /** @type {Map<string, ts.SourceFile>} */
  const parsed = new Map();
  for (const file of files.filter((file) => !file.endsWith(".json"))) {
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    parsed.set(file, ast);
    const name = names.get(file);
    if (name && ast.statements.some((node) => ts.isFunctionDeclaration(node) && node.name?.text.startsWith("assemble")))
      features.add(name);
  }
  /**
   * @param {string} file
   * @param {string | null} specifier
   * @param {string} kind
   */
  function add(file, specifier, kind) {
    const from = names.get(file) ?? sourceRelativePath(sourceRoot, file);
    if (typeof specifier !== "string") {
      unsupported.push(from);
      return;
    }
    if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
      external.push({ from, specifier, kind });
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
      missing.push({ from, specifier, kind });
      return;
    }
    const to = names.get(target) ?? sourceRelativePath(sourceRoot, target);
    edges.push({ from, to, kind: target.endsWith(".d.ts") ? "type" : kind });
  }
  for (const [file, ast] of parsed) {
    const declaration = file.endsWith(".d.ts");
    const path = names.get(file) ?? sourceRelativePath(sourceRoot, file);
    /**
     * @param {ts.Node} node
     * @param {boolean} [inComment]
     */
    function visit(node, inComment = false) {
      if (node.kind === ts.SyntaxKind.AnyKeyword && path !== "server/creative/assets/vendor/css-tokenizer.d.ts")
        explicitTypes.push({ path, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 });
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
          const specifiers =
            bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : null;
          const onlyTypes =
            declaration ||
            (ts.isExportDeclaration(node) && node.isTypeOnly) ||
            (ts.isImportDeclaration(node) && Boolean(node.importClause?.isTypeOnly)) ||
            (!(ts.isImportDeclaration(node) && node.importClause?.name) &&
              Boolean(specifiers && specifiers.length > 0 && specifiers.every((entry) => entry.isTypeOnly)));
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
          path === "server/gadget/module-loader.ts" &&
          value &&
          ts.isPropertyAccessExpression(value) &&
          value.name.text === "href" &&
          ts.isCallExpression(value.expression) &&
          ts.isIdentifier(value.expression.expression) &&
          value.expression.expression.text === "pathToFileURL" &&
          value.expression.arguments.length === 1 &&
          value.expression.arguments[0] &&
          ts.isIdentifier(value.expression.arguments[0]) &&
          value.expression.arguments[0].text === "path"
        )
          deploymentImports.push({ from: path, policy: "administrator-configured-absolute-file" });
        else add(file, value && ts.isStringLiteral(value) ? value.text : null, declaration ? "type" : "dynamic");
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
          path === "server/engines/shared-websocket.ts" &&
          value?.getText(ast) === 'join(dirname(require.resolve("ws/package.json")), "lib/websocket.js")'
        )
          add(file, "ws/package.json", "runtime");
        else
          add(
            file,
            node.arguments.length === 1 && value && ts.isStringLiteral(value) ? value.text : null,
            declaration ? "type" : "runtime",
          );
      }
      ts.forEachChild(node, (child) => visit(child, inComment));
      const comments = /** @type {ts.Node & { jsDoc?: readonly ts.JSDoc[] }} */ (node).jsDoc;
      for (const comment of comments || []) visit(comment, true);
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

/**
 * @param {string} reference
 * @param {boolean} required
 * @returns {import("./architecture-ratchet.mjs").ArchitectureBaseline | null}
 */
function priorBaseline(reference, required) {
  /** @param {readonly string[]} args */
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
  const reportPath = index >= 0 ? process.argv[index + 1] : undefined;
  if (reportPath)
    writeFileSync(
      reportPath,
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
