import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";

/** Review route factories as well as direct listeners outside the application router. */
export function ingressDeclarations(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const entries: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const field = (key: string) => node.properties.find((p) => p.name?.getText(source) === key);
      if (field("path") && field("handler"))
        entries.push(["router", field("method")?.getText(source) ?? "*", field("path")?.getText(source)].join(" "));
    }
    if (
      ts.isCallExpression(node) &&
      (/(^|\.)(createServer|serve|upgrade|WebSocketServer)$/.test(node.expression.getText(source)) ||
        node.arguments[0]?.getText(source) === '"upgrade"')
    )
      entries.push("listener " + node.expression.getText(source));
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && /^\/(api|health)(\/|$)/.test(node.text))
      entries.push("path " + node.text);
    if (ts.isRegularExpressionLiteral(node) && node.text.includes("api\\/")) entries.push("match " + node.text);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return entries.map((x) => x.replace(/\s+/g, " ")).sort();
}
export function ingressInventory() {
  const files = readdirSync("src/server", { recursive: true, encoding: "utf8" })
    .filter((s) => s.endsWith(".ts"))
    .sort();
  const inventory: Record<string, string[]> = {};
  for (const file of files) {
    const text = readFileSync("src/server/" + file, "utf8");
    if (!/api|health|handler|createServer|serve\(|upgrade|WebSocketServer/.test(text)) continue;
    const rules = ingressDeclarations(file, text);
    if (rules.length) inventory[file] = rules;
  }
  return inventory;
}
export function auditIngress() {
  const current = ingressInventory();
  const expected: Record<string, string[]> = JSON.parse(readFileSync("scripts/quality/ingress.json", "utf8"));
  return [...new Set([...Object.keys(current), ...Object.keys(expected)])]
    .filter((k) => JSON.stringify(current[k]) !== JSON.stringify(expected[k]))
    .map((k) => "Review ingress classification and guards before updating ingress.json: " + k);
}
if (import.meta.main) console.log(JSON.stringify(ingressInventory(), null, 2));
