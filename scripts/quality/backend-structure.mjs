import ts from "typescript";
import { readFileSync } from "node:fs";
import { isVendoredSource, sourceRelativePath } from "./vendored-sources.mjs";

const sourceFile = /^(server|client|cli)\/.*\.(?:[cm]?js|jsx|tsx?)$/;
const logicalOperators = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function controlFlow(node) {
  return (
    ts.isIfStatement(node) ||
    ts.isConditionalExpression(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isCatchClause(node) ||
    ts.isCaseClause(node)
  );
}

function isCallable(node) {
  return ts.isFunctionLike(node) && !!node.body;
}

function measure(body, includeClosures) {
  let complexity = 1;
  let nesting = 0;
  function visit(node, depth) {
    if (!includeClosures && isCallable(node)) return;
    if (controlFlow(node)) {
      complexity++;
      depth++;
      nesting = Math.max(nesting, depth);
    }
    if (ts.isBinaryExpression(node) && logicalOperators.has(node.operatorToken.kind)) complexity++;
    ts.forEachChild(node, (child) => visit(child, depth));
  }
  visit(body, 0);
  return { complexity, nesting };
}

function bindingCount(name) {
  return ts.isBindingPattern(name)
    ? name.elements.reduce(
        (total, element) => total + (ts.isBindingElement(element) ? bindingCount(element.name) : 0),
        0,
      )
    : 1;
}

// Composition factories can move the options pattern into their body. Keep
// counting each directly unpacked capability at that boundary.
function parameterCount(node, composition) {
  const count = node.parameters.reduce((total, parameter) => total + bindingCount(parameter.name), 0);
  if (!composition || !ts.isBlock(node.body)) return count;
  const inputs = new Set(node.parameters.map(({ name }) => (ts.isIdentifier(name) ? name.text : null)));
  const unpacked = new Map();
  for (const statement of node.body.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isObjectBindingPattern(name) || !initializer || !ts.isIdentifier(initializer)) continue;
      if (!inputs.has(initializer.text)) continue;
      unpacked.set(initializer.text, (unpacked.get(initializer.text) ?? 0) + bindingCount(name));
    }
  }
  return count + [...unpacked.values()].reduce((extra, fields) => extra + Math.max(0, fields - 1), 0);
}

function label(node, ast) {
  if (node.name) return node.name.getText(ast);
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
    return parent.name.getText(ast);
  if (ts.isExportAssignment(parent)) return "default";
  if (ts.isCallExpression(parent) && parent.arguments.includes(node))
    return `${parent.expression.getText(ast).replace(/\s+/g, " ")} argument ${parent.arguments.indexOf(node) + 1}`;
  return "anonymous";
}

/** Measure both class responsibilities and executable closures, including work moved into nested factories. */
export function inspectBackendStructure(root, files, parsed = new Map(), { includeVendored = false } = {}) {
  const classes = [];
  const functions = [];
  const violations = [];
  for (const file of files) {
    const path = sourceRelativePath(root, file);
    if (!sourceFile.test(path) || path.endsWith(".d.ts") || (!includeVendored && isVendoredSource(path))) continue;
    const ast = parsed.get(file) ?? ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const occurrences = new Map();
    function visit(node, scope) {
      const isClass = ts.isClassDeclaration(node) || ts.isClassExpression(node);
      const callable = isCallable(node);
      if (isClass || callable) {
        const name = label(node, ast);
        const kind = isClass ? "class" : ts.SyntaxKind[node.kind];
        const symbol = JSON.stringify([...scope, [kind, name]]);
        const occurrence = (occurrences.get(symbol) ?? 0) + 1;
        occurrences.set(symbol, occurrence);
        scope = [...scope, [kind, name, occurrence]];
        const key = JSON.stringify([path, ...scope]);
        const lines =
          ast.getLineAndCharacterOfPosition(node.end).line -
          ast.getLineAndCharacterOfPosition(node.getStart(ast)).line +
          1;
        let metrics, signals;
        if (isClass) {
          const methods = node.members.filter((member) => ts.isMethodDeclaration(member) && member.body);
          const constructor = node.members.find((member) => ts.isConstructorDeclaration(member) && member.body);
          metrics = {
            lines,
            methods: methods.length,
            dependencies:
              constructor?.parameters.reduce((total, parameter) => total + bindingCount(parameter.name), 0) ?? 0,
            fields: node.members.filter(ts.isPropertyDeclaration).length,
            complexity: Math.max(1, ...methods.map((method) => measure(method.body, true).complexity)),
          };
          signals = Object.entries({ methods: 14, lines: 260, dependencies: 7, fields: 8, complexity: 24 })
            .filter(([metric, limit]) => metrics[metric] > limit)
            .map(([metric]) => metric);
        } else {
          const own = measure(node.body, false);
          metrics = {
            lines,
            complexity: own.complexity,
            totalComplexity: measure(node.body, true).complexity,
            nesting: own.nesting,
            parameters: parameterCount(node, path.startsWith("client/composition/")),
          };
          signals = Object.entries({ lines: 260, complexity: 40, totalComplexity: 60, nesting: 6, parameters: 12 })
            .filter(([metric, limit]) => metrics[metric] > limit)
            .map(([metric]) => metric);
        }
        const value = { path, name, kind, key, ...metrics, signals };
        (isClass ? classes : functions).push(value);
        if (signals.length >= (isClass ? 2 : 1)) violations.push({ ...value, metrics });
      }
      ts.forEachChild(node, (child) => visit(child, scope));
    }
    visit(ast, []);
  }
  return { classes, functions, violations };
}
