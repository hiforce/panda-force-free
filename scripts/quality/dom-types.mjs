import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { JSDOM } from "jsdom";

const elements = new Map();
function rememberElement(id, tag) {
  const selector = "#" + id;
  const tags = elements.get(selector) ?? new Set();
  tags.add(tag);
  elements.set(selector, tags);
}
function markup(source) {
  if (!source.includes("id=")) return;
  const window = new JSDOM(source).window;
  for (const element of window.document.querySelectorAll("[id]")) {
    if (!element.id.includes("PANDA_DYNAMIC")) rememberElement(element.id, element.localName);
  }
  window.close();
}
markup(readFileSync("public/index.html", "utf8"));
const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(directory + "/" + entry.name) : [directory + "/" + entry.name],
  );
for (const file of walk("src/client").filter((file) => /\.[jt]s$/.test(file) && !file.endsWith(".d.ts"))) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const tags = new Map();
  const modalNames = new Set(
    source.statements.flatMap((statement) => {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !statement.moduleSpecifier.text.endsWith("/ui/modal-dialog.js")
      )
        return [];
      const names = statement.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) return [];
      return names.elements
        .filter((entry) => (entry.propertyName ?? entry.name).text === "ModalDialog")
        .map((entry) => entry.name.text);
    }),
  );
  function collect(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      node.initializer.expression.getText(source) === "document.createElement" &&
      ts.isStringLiteral(node.initializer.arguments[0])
    )
      tags.set(node.name.text, node.initializer.arguments[0].text);
    ts.forEachChild(node, collect);
  }
  collect(source);
  function visit(node) {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && modalNames.has(node.expression.text)) {
      const options = node.arguments?.[1];
      if (options && ts.isObjectLiteralExpression(options)) {
        const id = options.properties.find(
          (entry) => ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.name) && entry.name.text === "id",
        );
        if (id && ts.isPropertyAssignment(id) && ts.isStringLiteral(id.initializer))
          rememberElement(id.initializer.text, "dialog");
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) markup(node.text);
    if (ts.isTemplateExpression(node))
      markup(node.head.text + node.templateSpans.map((span) => "PANDA_DYNAMIC" + span.literal.text).join(""));
    if (
      ts.isBinaryExpression(node) &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "id" &&
      ts.isStringLiteral(node.right) &&
      tags.has(node.left.expression.getText(source))
    )
      rememberElement(node.right.text, tags.get(node.left.expression.getText(source)));
    ts.forEachChild(node, visit);
  }
  visit(source);
}
const source =
  "// Generated from interface templates by scripts/quality/dom-types.mjs.\nexport interface InterfaceElements {\n" +
  [...elements]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([id, tags]) =>
        `  ${JSON.stringify(id)}: HTMLElementTagNameMap[${[...tags]
          .sort()
          .map((tag) => JSON.stringify(tag))
          .join(" | ")}];`,
    )
    .join("\n") +
  '\n}\nexport type SelectedElement<S extends string> = S extends keyof InterfaceElements ? InterfaceElements[S] : S extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[S] : S extends `${infer T extends keyof HTMLElementTagNameMap}${"[" | "." | "#"}${string}` ? HTMLElementTagNameMap[T] : S extends `${string}[type="submit"]${string}` ? HTMLButtonElement | HTMLInputElement : HTMLElement;\n';
const path = "src/client/core/dom-elements.d.ts";
if (process.argv.includes("--write")) writeFileSync(path, source);
else if (readFileSync(path, "utf8") !== source)
  throw new Error("Interface element types are stale; run bun scripts/quality/dom-types.mjs --write");
