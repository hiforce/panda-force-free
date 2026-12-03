import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  interfaceStyleFiles,
  inspectInterfaceStyles,
  interfaceStyleDebt,
  reviewInterfaceStyleDebt,
} from "../../scripts/quality/interface-styles.mjs";

test("interface style boundaries reject independent gutters and palette overrides", () => {
  const source = Object.fromEntries(interfaceStyleFiles.map((file) => [file, readFileSync(file, "utf8")]));
  expect(inspectInterfaceStyles(source).failures).toEqual([]);
  for (const violation of [
    ".settings-page { padding: 40px; }",
    ".settings-page { padding-inline: 60px; }",
    ".settings-field { color: #123456; }",
    ".topbar { height: 93px; }",
    ".settings-row { display: block !important; }",
    ":root { --pf-page-padding: 91px; }",
    ":root { --workspace-document-width: 800px; }",
    ".settings-content { scrollbar-color: gray black; }",
  ]) {
    const invalid = { ...source, "public/settings-workspace.css": source["public/settings-workspace.css"] + violation };
    expect(inspectInterfaceStyles(invalid).failures.length).toBeGreaterThan(0);
  }
  expect(
    inspectInterfaceStyles({
      ...source,
      "public/workbench.css": source["public/workbench.css"] + ".window-brand { display: none !important; }",
    }).failures.length,
  ).toBeGreaterThan(0);
  expect(
    inspectInterfaceStyles({
      ...source,
      "public/workbench-layout.css":
        source["public/workbench-layout.css"] + ".panda-workspace .conversation-shell { container-type: inline-size; }",
    }).failures.length,
  ).toBeGreaterThan(0);
});

test("style debt identifies full declarations and cannot be moved or enlarged", () => {
  const sources = {
    "public/style.css": `/* #ffeedd !important */
      #abcdef { background-image: url("assets/icon.svg#abcd"); content: "#abcd !important"; }
      @media (width < 700px) { .heading { color: #fed; display: block !important; } }`,
    "public/workbench.css": ".hero { background: linear-gradient(#1234, #fff); }",
  };
  const existing = interfaceStyleDebt(sources);
  expect(Object.values(existing)).toEqual([1, 1, 1, 1]);
  const duplicate = interfaceStyleDebt({
    ...sources,
    "public/style.css": sources["public/style.css"] + "@media (width < 700px) { .heading { color: #FED; } }",
  });
  const shifted = interfaceStyleDebt({
    ...sources,
    "public/style.css": sources["public/style.css"].replace("700px", "900px"),
  });
  expect(reviewInterfaceStyleDebt(existing, existing)).toEqual([]);
  expect(reviewInterfaceStyleDebt(duplicate, existing, false)).toHaveLength(1);
  expect(reviewInterfaceStyleDebt(shifted, existing, false)).toHaveLength(2);
  const moved = interfaceStyleDebt({
    ...sources,
    "public/workbench.css": "",
    "public/new-page/surface.css": sources["public/workbench.css"],
  });
  const changedDeclaration = interfaceStyleDebt({
    ...sources,
    "public/workbench.css": ".hero { background: radial-gradient(#1234, #fff); }",
  });
  expect(reviewInterfaceStyleDebt(moved, existing, false)).toHaveLength(2);
  expect(reviewInterfaceStyleDebt(changedDeclaration, existing, false)).toHaveLength(2);
  expect(interfaceStyleDebt({ "public/appearance.css": ":root { --pf-accent: #cff; }" })).toEqual({});

  expect(reviewInterfaceStyleDebt(existing, shifted)).toHaveLength(4);
  expect(reviewInterfaceStyleDebt({}, existing, false)).toEqual([]);
  expect(reviewInterfaceStyleDebt({}, existing)).toHaveLength(4);
});
