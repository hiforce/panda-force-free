import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as creativeTools from "../../scripts/build/creative-tools.mjs";
import { inputDigest, validate } from "../../scripts/build/creative-tools.mjs";

const manifest = () => JSON.parse(readFileSync("scripts/build/creative-tools/manifest.json", "utf8"));
test("creative tool profiles require platform coverage and explicit plugin dependencies", () => {
  expect(Object.keys(validate().profiles)).toEqual([
    "common",
    "slides",
    "images",
    "research",
    "writing",
    "web",
    "video",
  ]);
  const missing = manifest();
  missing.reviewedPlugins.push({ id: "new-plugin", profiles: ["missing-toolchain"] });
  expect(() => validate(missing)).toThrow("Unknown tool profile");
  const platform = manifest();
  delete platform.platforms.rocky9.slides;
  expect(() => validate(platform)).toThrow("Missing Rocky package mapping");
  expect(() => validate(manifest(), { dependencies: { pptxgenjs: "4.0.1" } })).toThrow(
    "differ from the reviewed profiles",
  );
});

test("creative-tools sibling declaration matches runtime exports and stays approved for public export", () => {
  const runtimeExports = Object.keys(creativeTools).sort();
  expect(runtimeExports).toEqual(["inputDigest", "validate"]);
  const declarationSource = readFileSync("scripts/build/creative-tools.d.mts", "utf8");
  const ast = ts.createSourceFile("creative-tools.d.mts", declarationSource, ts.ScriptTarget.Latest, true);
  const declaredValues = ast.statements
    .filter(
      (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) &&
        Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) &&
        Boolean(node.name),
    )
    .map((node) => node.name!.text)
    .sort();
  expect(declaredValues).toEqual(runtimeExports);

  const validated = validate();
  expect(validated.schema).toBe(1);
  expect(Array.isArray(validated.reviewedPlugins)).toBe(true);
  expect(validated.platforms.rocky9).toBeDefined();
  expect(Object.keys(validated.fonts).length).toBeGreaterThan(0);

  const digest = inputDigest();
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  const baseImages = JSON.parse(readFileSync("scripts/build/base-images.json", "utf8")) as {
    creativeInputsSha256: string;
  };
  expect(digest).toBe(baseImages.creativeInputsSha256);

  const publicFiles = JSON.parse(readFileSync("release/community/public-files.json", "utf8")) as string[];
  expect(publicFiles).toContain("scripts/build/creative-tools.d.mts");
  expect(publicFiles).toContain("scripts/build/creative-tools.mjs");
});
