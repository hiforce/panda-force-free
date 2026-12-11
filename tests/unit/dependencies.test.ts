import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, sep } from "node:path";
import {
  currentArchitectureBaseline,
  inspectArchitecture,
  reviewArchitecture,
  reviewBaselineChange,
} from "../../scripts/quality/architecture-ratchet.mjs";
import { inspectDependencies } from "../../scripts/quality/dependencies.mjs";
import { describeArchitectureRules } from "../../scripts/quality/architecture-rules.mjs";
import { inspectVendoredSources } from "../../scripts/quality/vendored-sources.mjs";

const directories: string[] = [];
test("CLI callables use the same structure budget as the server and browser", () => {
  const sources = {
    "cli/commands.ts": "export function dispatch() {" + "if(true){".repeat(7) + "return 1;" + "}".repeat(8),
  };
  const result = graph(sources);
  expect(result.structure.violations).toHaveLength(1);
  expect(result.structure.violations[0]).toMatchObject({
    path: "cli/commands.ts",
    name: "dispatch",
    metrics: { nesting: 7 },
    signals: ["nesting"],
  });
});

test("the structure ratchet exempts exact vendor files while keeping their dependency edges", () => {
  const pdf = "server/materials/vendor/pdf-parser.mjs";
  const tokenizer = "server/creative/assets/vendor/css-tokenizer.js";
  const owned = "server/materials/vendor/application-wrapper.ts";
  const lookalike = "server/materials/vendor\\pdf-parser.mjs";
  const dependency = "shared/material-contract.ts";
  const source = "export function parse() {" + "if(true){".repeat(7) + "return 1;" + "}".repeat(8);
  const ownedPaths = sep === "/" ? [owned, lookalike] : [owned];
  const result = graph({
    [pdf]: 'import "../../../shared/material-contract.js";' + source,
    [tokenizer]: source,
    [owned]: source,
    [dependency]: "export {};",
    ...(sep === "/" ? { [lookalike]: source } : {}),
  });
  expect(result.structure.violations.map(({ path }) => path).sort()).toEqual(ownedPaths);
  expect(result.structure.functions.map(({ path }) => path).sort()).toEqual(ownedPaths);
  expect(result.edges).toContainEqual({ from: pdf, to: dependency, kind: "runtime" });
});

test("vendored source integrity rejects altered distributions, invalid pins and symlink substitutions", () => {
  const root = mkdtempSync(join(tmpdir(), "panda-vendor-integrity-"));
  directories.push(root);
  const source = join(import.meta.dir, "../../src");
  const pdf = "server/materials/vendor/pdf-parser.mjs";
  const provenance = "server/materials/vendor/provenance.json";
  const tokenizer = "server/creative/assets/vendor/css-tokenizer.js";
  for (const path of [pdf, provenance, tokenizer]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(source, path), join(root, path));
  }
  expect(inspectVendoredSources(root)).toEqual([]);
  writeFileSync(join(root, tokenizer), "unreviewed tokenizer bytes");
  writeFileSync(join(root, pdf), "unreviewed parser bytes");
  expect(inspectVendoredSources(root)).toEqual([
    { path: tokenizer, reason: "Vendored source differs from its reviewed SHA-256" },
    { path: pdf, reason: "Vendored source differs from its reviewed SHA-256" },
  ]);
  writeFileSync(join(root, provenance), "{}");
  expect(inspectVendoredSources(root)).toContainEqual({ path: pdf, reason: "Missing or invalid reviewed SHA-256" });
  copyFileSync(join(source, provenance), join(root, provenance));
  renameSync(join(root, pdf), join(root, "unreviewed.mjs"));
  expect(inspectVendoredSources(root)).toContainEqual({
    path: pdf,
    reason: "Cannot read vendored source or provenance as regular files",
  });
  symlinkSync(join(source, pdf), join(root, pdf));
  expect(inspectVendoredSources(root)).toContainEqual({
    path: pdf,
    reason: "Cannot read vendored source or provenance as regular files",
  });
});

test("explicit any is rejected in owned source and permitted in the pinned tokenizer declaration", () => {
  const result = graph({
    "server/owned.ts": "export function inspect(value: any) { return value; }",
    "client/owned.js": "/** @param {any} value */\nexport function inspect(value) { return value; }",
    "client/docs.js": "// Any value may be omitted.\nexport {};",
    "server/creative/assets/vendor/css-tokenizer.d.ts": "export declare function detect(value: any): boolean;",
  });
  expect(result.explicitTypes.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
    { path: "client/owned.js", line: 1 },
    { path: "server/owned.ts", line: 1 },
  ]);
});

test("only publication storage and offline content migration use the native SQLite read adapter", () => {
  const sources = {
    "server/database/read-queries.ts": "",
    "server/database/provider.ts": "",
    "server/delivery/storage/workflow.ts":
      'import "../../database/read-queries.js"; import "../../database/provider.js";',
    "server/delivery/workflow.ts": 'import "../database/read-queries.js";',
    "server/delivery/integration/feature.ts": 'import "../../database/read-queries.js";',
    "server/publishing/variant-service.ts": 'import "../database/read-queries.js";',
    "server/content-migration/history/context.ts": 'import type { ReadQueries } from "../../database/read-queries.js";',
    "server/content-migration/history/service.ts": 'import "../../database/read-queries.js";',
    "server/project-content/migration/snapshot.ts": 'import "../../database/read-queries.js";',
    "server/project-content/repository.ts": 'import "../database/read-queries.js";',
  };
  expect(
    graph(sources)
      .violations.map(({ from, to }) => [from, to])
      .sort(),
  ).toEqual([
    ["server/content-migration/history/service.ts", "server/database/read-queries.ts"],
    ["server/delivery/integration/feature.ts", "server/database/read-queries.ts"],
    ["server/delivery/storage/workflow.ts", "server/database/provider.ts"],
    ["server/delivery/workflow.ts", "server/database/read-queries.ts"],
    ["server/project-content/repository.ts", "server/database/read-queries.ts"],
    ["server/publishing/variant-service.ts", "server/database/read-queries.ts"],
  ]);
});

test("the browser entry point owns surface composition and reusable views receive injected capabilities", () => {
  const result = graph({
    "client/composition/application.ts": 'import "./views.js";',
    "client/composition/views.js": 'import "../application/ports.js"; import "../projects/view.js";',
    "client/application/ports.js": "export {};",
    "client/projects/view.js": "export {};",
    "client/composition/app.js": 'import "./application.js";',
    "client/auth/auth-bootstrap.ts": 'await import("../composition/app.js");',
    "client/workbench/controller.js":
      'import "../composition/views.js"; import "../composition/app.js"; import "../auth/auth-bootstrap.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/workbench/controller.js", "client/auth/auth-bootstrap.ts"],
    ["client/workbench/controller.js", "client/composition/app.js"],
    ["client/workbench/controller.js", "client/composition/views.js"],
  ]);
});

test("browser bundle paths and numeric retries resolve to their declared entries before checking boundaries", () => {
  const unknown = [
    "/missing.bundle.js?retry=17",
    "/database-maintenance.bundle.js?retry=no",
    "/database-maintenance.bundle.js?retry=17&v=1",
    "/database-maintenance.bundle.js?retry=1?retry=17",
    "/database-maintenance.bundle.js?retry=17#fragment",
    "/elsewhere/database-maintenance.bundle.js?retry=17",
    "//database-maintenance.bundle.js?retry=17",
  ];
  const from = "server/service.ts";
  const to = "client/database/maintenance.ts";
  const result = graph({
    [from]: ["/database-maintenance.bundle.js", "/database-maintenance.bundle.js?retry=17", ...unknown]
      .map((path) => `void import(${JSON.stringify(path)});`)
      .join("\n"),
    [to]: "export {};",
  });
  expect(result.edges).toEqual([{ from, to, kind: "dynamic" }]);
  expect(result.architecture.serverClientPaths).toEqual([[from, to]]);
  expect(result.missing).toEqual(unknown.map((specifier) => ({ from, specifier, kind: "dynamic" })));
});

test("browser composition can assemble peer factories while features cannot wire each other", () => {
  const result = graph({
    "client/composition/application.ts": 'import "./session.js";',
    "client/composition/session.ts": 'import "../application/approval.js"; export function assembleSession() {}',
    "client/application/approval.ts":
      'import "./transport.js"; import "../composition/session.js"; export function assembleApproval() {}',
    "client/application/transport.ts": "export function assembleTransport() {}",
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/application/approval.ts", "client/application/transport.ts"],
    ["client/application/approval.ts", "client/composition/session.ts"],
  ]);
});

test("conversation renderers use presentation and interaction ports without shell dependencies", () => {
  const result = graph({
    "client/conversation-renderers/message.js": `import "../conversation-presentation/content.js";
      import "../conversation-interactions/async-questions.js";
      import type { RenderPort } from "../contracts/state.js";
      import type { State } from "../workbench/state.js";
      await import("../composer/uploads.js");`,
    "client/conversation-presentation/content.js": 'import "../i18n/markup.js";',
    "client/conversation-presentation/localized.js": 'export * from "../i18n/forwarded.js";',
    "client/conversation-presentation/markdown.js": 'import "../composer/uploads.js";',
    "client/conversation-interactions/async-questions.js": 'import "../ui/user-input.js";',
    "client/conversation-interactions/history.js": 'import "../conversation-renderers/message.js";',
    "client/ui/user-input.js": "export {};",
    "client/i18n/markup.js": "export {};",
    "client/i18n/forwarded.js": 'await import("../composer/uploads.js");',
    "client/contracts/state.ts": "export interface RenderPort {}",
    "client/workbench/state.ts": "export interface State {}",
    "client/composer/uploads.js": "export {};",
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/conversation-interactions/history.js", "client/conversation-renderers/message.js"],
    ["client/conversation-presentation/markdown.js", "client/composer/uploads.js"],
    ["client/conversation-renderers/message.js", "client/composer/uploads.js"],
    ["client/conversation-renderers/message.js", "client/workbench/state.ts"],
    ["client/i18n/forwarded.js", "client/composer/uploads.js"],
  ]);
});

test("session sidebar receives project contracts through composition", () => {
  const result = graph({
    "client/sidebar/controller.ts": `import type { ProjectsPort } from "../contracts/features.js";
      import "../ui/anchored-menu.js";
      import "../projects/visibility-api.js";
      await import("../composition/application.js");`,
    "client/contracts/features.ts": "export interface ProjectsPort {}",
    "client/ui/anchored-menu.ts": "export {};",
    "client/projects/visibility-api.ts": "export {};",
    "client/composition/application.ts": 'import "../sidebar/controller.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/sidebar/controller.ts", "client/composition/application.ts"],
    ["client/sidebar/controller.ts", "client/projects/visibility-api.ts"],
  ]);
});

test("the client root contains only the browser ambient declaration", () => {
  const result = graph({
    "client/globals.d.ts": "export {};",
    "client/orphan.ts": "export {};",
    "client/composer/owned.ts": "export {};",
  });
  expect(result.violations).toEqual([
    {
      from: "client/orphan.ts",
      ruleId: "browser.module-owner",
      reason: "Browser modules must live in an owning directory",
    },
  ]);
});

test("boundary policy inventory gives rules and exceptions unique IDs, reasons and scopes", () => {
  const rules = describeArchitectureRules();
  const entries = rules.flatMap((rule) => [rule, ...(rule.exemptions ?? [])]);
  expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
  expect(entries.every(({ id, reason, from, to, when }) => id && reason && (from || to || when))).toBe(true);
  expect(rules.find(({ id }) => id === "browser-interface.conversation-renderers")).toMatchObject({
    checks: [{ type: "internal-import", order: 1 }],
  });
  expect(rules.find(({ id }) => id === "browser-interface.sidebar")?.exemptions).toContainEqual(
    expect.objectContaining({ id: "browser-interface.sidebar.interface-port.ui", to: "/^client\\/ui\\//" }),
  );
  expect(rules.find(({ id }) => id === "external.portable-runtime")).toMatchObject({
    checks: [{ type: "external-import", order: 3 }],
  });
  expect(rules.find(({ id }) => id === "browser.module-owner")).toMatchObject({
    checks: [{ type: "module-location", order: 1 }],
  });
  expect(rules.find(({ id }) => id === "database.sqlite-read-capability")).toMatchObject({
    to: "server/database/read-queries.ts",
    exemptions: [
      { id: "database.sqlite-read-capability.publication-and-offline-migration", stop: true },
      { id: "database.sqlite-read-capability.migration-context-type", kinds: ["type"], stop: true },
    ],
  });
});

test("rule-specific exceptions continue without bypassing later direct rules", () => {
  const result = graph({
    "client/sidebar/sidebar.ts":
      'import "../ui/widget.js"; import "../../server/host.js"; export function assembleSidebar() {}',
    "client/ui/widget.ts": "export function assembleWidget() {}",
    "server/host.ts": "export {};",
    "client/workspace-tools/browser.ts": 'import "../original-storage/api.js"; export function assembleBrowser() {}',
    "client/original-storage/api.ts": "export function assembleStorage() {}",
  });
  expect(result.violations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ruleId: "browser-interface.sidebar", to: "server/host.ts" }),
      expect.objectContaining({ ruleId: "composition.feature-peers", to: "client/ui/widget.ts" }),
      expect.objectContaining({ ruleId: "composition.feature-peers", to: "client/original-storage/api.ts" }),
    ]),
  );
  expect(result.importExemptions).toContainEqual(
    expect.objectContaining({ exemptionId: "workspace-tools.storage-api.storage-api" }),
  );
  expect(result.importExemptions).toContainEqual(
    expect.objectContaining({ exemptionId: "browser-interface.sidebar.interface-port.ui" }),
  );
});

test("specific terminal allowances stop direct checks and retain the original graph edge", () => {
  const from = "server/templates/storage/native-registry.ts";
  const to = "server/templates/native/version-policy.ts";
  const result = graph({
    [from]: 'import "../native/version-policy.js"; export function assembleRegistry() {}',
    [to]: "export function assemblePolicy() {}",
  });
  expect(result.violations).toEqual([]);
  expect(result.edges).toContainEqual({ from, to, kind: "runtime" });
  expect(result.importExemptions).toContainEqual(
    expect.objectContaining({ from, to, exemptionId: "ALLOW.template-native-registry-policy" }),
  );
});

test("duplicate external imports keep their independent policy diagnoses", () => {
  const result = graph({
    "client/core/file.ts": 'import "node:fs"; import "node:fs"; import type { Stats } from "node:fs";',
  });
  expect(result.violations.map(({ ruleId, kind }) => [ruleId, kind])).toEqual([
    ["external.portable-runtime", "runtime"],
    ["external.portable-runtime", "runtime"],
    ["external.portable-runtime", "type"],
  ]);
});

test("source intake and template previews cannot import installed formats or plugin operations", () => {
  const result = graph({
    "client/source-import/inspection.ts": `import type { Port } from "../contracts/imports.js";
      export { scan } from "./scanner.js";`,
    "client/source-import/scanner.ts": 'export { scan } from "../templates/native.js";',
    "client/template-previews/panel.ts": 'await import("../plugins/api.js");',
    "client/template-previews/api.ts": 'import "../core/http-json.js";',
    "client/templates/native.ts": "export const scan = true;",
    "client/plugins/api.ts": "export {};",
    "client/core/http-json.ts": "export {};",
    "client/contracts/imports.ts": "export interface Port {}",
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/source-import/scanner.ts", "client/templates/native.ts"],
    ["client/template-previews/panel.ts", "client/plugins/api.ts"],
  ]);
});

test("storage settings and workspace tools share a connection API without exchanging views", () => {
  const result = graph({
    "client/original-storage/settings.ts":
      'import "../storage-connections/request.js"; import type { Editor } from "../workspace-tools/editor.js";',
    "client/original-storage/api.ts": "export {};",
    "client/storage-connections/request.ts": 'import "../core/http-json.js";',
    "client/storage-connections/providers.ts": 'export { default } from "../workspace-tools/editor.js";',
    "client/workspace-tools/details.ts":
      'import "../original-storage/api.js"; await import("../original-storage/settings.js");',
    "client/workspace-tools/editor.ts": "export interface Editor {}; export default 1;",
    "client/core/http-json.ts": "export {};",
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/original-storage/settings.ts", "client/workspace-tools/editor.ts"],
    ["client/storage-connections/providers.ts", "client/workspace-tools/editor.ts"],
    ["client/workspace-tools/details.ts", "client/original-storage/settings.ts"],
  ]);
});

test("composition dependencies still count when unpacked after the signature", () => {
  const fields = Array.from({ length: 13 }, (_, index) => "capability" + index).join(",");
  const result = graph({
    "client/composition/views.js": `export function assemble(options) {
      const {${fields}} = options;
      return capability0;
    }`,
  });
  const finding = result.structure.violations.find(({ name }) => name === "assemble");
  expect(finding?.metrics.parameters).toBe(13);
  expect(finding?.signals).toEqual(["parameters"]);
});

test("browser infrastructure is independent of the shell and features", () => {
  const result = graph({
    "client/core/http-client.ts": 'import type { Route } from "../shell/routes.js";',
    "client/core/storage.ts": 'await import("../documents/browser.js");',
    "client/core/unsafe.ts": 'import "../../gadget/system/chat/client.js";',
    "client/shell/routes.ts": "export interface Route {}",
    "client/documents/browser.ts": 'import "../core/http-client.js";',
    "gadget/system/chat/client.ts": "export {};",
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/core/http-client.ts", "client/shell/routes.ts"],
    ["client/core/storage.ts", "client/documents/browser.ts"],
    ["client/core/unsafe.ts", "gadget/system/chat/client.ts"],
  ]);
});

test("knowledge workflows cannot acquire concrete storage, transport or native task authority", () => {
  const result = graph({
    "server/knowledge/tasks/service.ts":
      'import "../storage/records.js";import type {Content} from "../integration/files.js";',
    "server/knowledge/tasks/raw.ts": 'import {Database} from "bun:sqlite";',
    "server/knowledge/tasks/contracts.ts": "export interface Task {}",
    "server/knowledge/storage/records.ts": 'import "../tasks/service.js";',
    "server/knowledge/integration/files.ts": "export interface Content {}",
    "server/knowledge/integration/feature.ts": 'import "../storage/records.js";',
    "server/engines/application-tools/adapter.ts": 'import type {Task} from "../../knowledge/tasks/contracts.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map((value) => value.from).sort()).toEqual(
    [
      "server/engines/application-tools/adapter.ts",
      "server/knowledge/storage/records.ts",
      "server/knowledge/tasks/raw.ts",
      "server/knowledge/tasks/service.ts",
      "server/knowledge/tasks/service.ts",
    ].sort(),
  );
});

test("backend responsibility detection combines independent concentration signals instead of a file-length rule", () => {
  const manyMethods = Array.from({ length: 16 }, (_, i) => `action${i}(){return ${i}}`).join(""),
    dependencies = Array.from({ length: 8 }, (_, i) => `private d${i}: unknown`).join(",");
  const result = graph({
    "server/knowledge/tasks/concentrated.ts": `export class Concentrated {constructor(${dependencies}){}${manyMethods}}`,
    "server/knowledge/tasks/padded.ts": `export class Cohesive {${"\n".repeat(280)}execute(){return true}}`,
  });
  expect(result.structure.violations.map((value) => value.name)).toEqual(["Concentrated"]);
  expect(result.structure.violations[0]!.lines).toBe(1);
  expect(result.structure.classes.find((value) => value.name === "Cohesive")!.lines).toBeGreaterThan(260);
});
test("knowledge generation persistence may use its neutral port but cannot acquire rule workflows", () => {
  const result = graph({
    "server/knowledge/generation/contracts.ts": "export interface Jobs {}",
    "server/knowledge/generation/service.ts": 'import type {Store} from "../storage/policies.js";',
    "server/knowledge/generation/selection.ts": "export const choose = () => [];",
    "server/knowledge/storage/policies.ts":
      'import type {Jobs} from "../generation/contracts.js";import "../generation/selection.js";export interface Store {}',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map((value) => value.from).sort()).toEqual([
    "server/knowledge/generation/service.ts",
    "server/knowledge/storage/policies.ts",
  ]);
});

test("builds, publishing and content access integrate without selecting concrete persistence", () => {
  const result = graph({
    "server/builds/integration/feature.ts":
      'import "../artifacts.js"; import type { Jobs } from "../job-port.js"; import "../adapters/http-executor.js";',
    "server/builds/artifacts.ts": "export {};",
    "server/builds/adapters/http-executor.ts": "export {};",
    "server/builds/job-port.ts": "export interface Jobs {}",
    "server/publishing/integration/feature.ts":
      'import type { Database } from "bun:sqlite"; import "../variant-repository.js";',
    "server/publishing/variant-repository.ts": "export {};",
    "server/publishing/file-variant-repository.ts": "export {};",
    "server/publishing/ports.ts":
      'import type { Adapter } from "./file-variant-repository.js"; import type { Ledger } from "../packages/mysql-ledger.js";',
    "server/packages/mysql-ledger.ts": "export interface Ledger {}",
    "server/content-access/integration/feature.ts":
      'import "../storage/grants.js"; import type { Store } from "../storage/ports.js"; import "fs/promises";',
    "server/content-access/storage/grants.ts": "export {};",
    "server/content-access/storage/ports.ts": "export interface Store {}",
    "server/application/publication.ts":
      'import "../publishing/integration/feature.js"; import "../publishing/variant-repository.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "bun:sqlite",
    "fs/promises",
    "server/builds/adapters/http-executor.ts",
    "server/builds/artifacts.ts",
    "server/content-access/storage/grants.ts",
    "server/packages/mysql-ledger.ts",
    "server/publishing/file-variant-repository.ts",
    "server/publishing/variant-repository.ts",
  ]);
});
test("editorial workflows and assembly use proposal and job ports without native storage imports", () => {
  const result = graph({
    "server/editorial/integration/feature.ts": 'import type { Database } from "bun:sqlite";',
    "server/editorial/integration/mysql-feature.ts": 'import "../mysql-session.js";',
    "server/editorial/mysql-applications.ts": 'import type { Repository } from "./mysql-repository.js";',
    "server/editorial/jobs/service.ts": 'import type { Repository } from "./repository.js";',
    "server/editorial/mysql-session.ts": "export {};",
    "server/editorial/mysql-repository.ts": "export interface Repository {}",
    "server/editorial/jobs/repository.ts": "export interface Repository {}",
    "server/application/editorial.ts": 'import "../editorial/mysql-session.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "bun:sqlite",
    "server/editorial/jobs/repository.ts",
    "server/editorial/mysql-repository.ts",
    "server/editorial/mysql-session.ts",
  ]);
});

test("social publication workflows accept injected persistence through plan and lease contracts", () => {
  const result = graph({
    "server/delivery/integration/social-feature.ts": 'import type { Database } from "bun:sqlite";',
    "server/delivery/integration/mysql-social-feature.ts": 'import type { Storage } from "./mysql-persistence.js";',
    "server/delivery/integration/mysql-persistence.ts": "export interface Storage {}",
    "server/delivery/social/service.ts": 'import type { Repository } from "../storage/workflows.js";',
    "server/delivery/workflows/mysql-effects.ts":
      'import type { NativeRepository } from "../storage/mysql-workflows.js";',
    "server/delivery/storage/workflows.ts":
      'import type { Store } from "../workflow-storage-port.js"; export interface Repository {}',
    "server/delivery/storage/runtime-leak.ts": 'import "../workflow-storage-port.js";',
    "server/delivery/workflow-storage-port.ts": "export interface Store {}",
    "server/delivery/storage/mysql-workflows.ts": "export interface NativeRepository {}",
    "server/application/publication.ts": 'import { Repository } from "../delivery/storage/workflows.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "bun:sqlite",
    "server/delivery/integration/mysql-persistence.ts",
    "server/delivery/storage/mysql-workflows.ts",
    "server/delivery/storage/workflows.ts",
    "server/delivery/workflow-storage-port.ts",
  ]);
});

test("Harness feature receives host workspaces, profile factories and history lookup as ports", () => {
  const result = graph({
    "server/harness/feature.ts":
      'import { stat } from "node:fs/promises"; import "./profiles.js"; import "./history-lookup-command.js";',
    "server/harness/profiles.ts": "export {};",
    "server/harness/history-lookup-command.ts": "export {};",
    "server/application/conversations.ts": 'import "../harness/profiles.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "node:fs/promises",
    "server/harness/history-lookup-command.ts",
    "server/harness/profiles.ts",
  ]);
});

test("plugin and sample feature composition receives ledgers, bundles and execution artifacts", () => {
  const result = graph({
    "server/plugins/integration/feature.ts": 'import "../storage/database.js";',
    "server/plugins/integration/site-sample-feature.ts":
      'import type { Database } from "bun:sqlite"; import "../../builds/adapters/http-executor.js";',
    "server/plugins/integration/site-fixture-preview.ts": 'import type { Artifacts } from "../../builds/artifacts.js";',
    "server/plugins/storage/database.ts": "export {};",
    "server/builds/adapters/http-executor.ts": "export {};",
    "server/builds/integration/sample-routes.ts": 'import type { Artifacts } from "../artifacts.js";',
    "server/builds/artifacts.ts": "export interface Artifacts {}",
    "server/application/plugin-runtime.ts": 'import "../plugins/storage/database.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "bun:sqlite",
    "server/builds/adapters/http-executor.ts",
    "server/builds/artifacts.ts",
    "server/builds/artifacts.ts",
    "server/plugins/storage/database.ts",
  ]);
});

test("site delivery commands and workers receive their record and lease ports", () => {
  const result = graph({
    "server/delivery/service.ts": 'import type { Repository } from "./mysql-repository.js";',
    "server/delivery/mysql-repository.ts": "export interface Repository {}",
    "server/delivery/worker.ts": 'import type { Repository } from "./repository.js";',
    "server/delivery/worker-loop.ts": 'import type { Repository } from "./repository.js";',
    "server/delivery/repository.ts": "export interface Repository {}",
    "server/application/publication.ts": 'import "../delivery/repository.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to }) => to).sort()).toEqual([
    "server/delivery/mysql-repository.ts",
    "server/delivery/repository.ts",
    "server/delivery/repository.ts",
  ]);
});

test("connection setup and credential workflows receive connection, consent and key ports", () => {
  const result = graph({
    "server/connections/integration/feature.ts": 'import type { Database } from "bun:sqlite";',
    "server/connections/integration/mysql-feature.ts": 'import "./mysql-key-provider.js";',
    "server/connections/integration/mysql-key-provider.ts": "export {};",
    "server/connections/integration/runtime.ts": 'import type { LocalTargets } from "../adapters/local-targets.js";',
    "server/connections/adapters/local-targets.ts": "export interface LocalTargets {}",
    "server/connections/persistence.ts": 'import type { Repository } from "./accounts/repository.js";',
    "server/connections/accounts/repository.ts": "export interface Repository {}",
    "server/connections/oauth/service.ts": 'import type { Attempts } from "./attempts.js";',
    "server/connections/oauth/attempts.ts": "export interface Attempts {}",
    "server/application/publication-connections.ts": 'import "../connections/integration/mysql-key-provider.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ to, specifier }) => to ?? specifier).sort()).toEqual([
    "bun:sqlite",
    "server/connections/accounts/repository.ts",
    "server/connections/adapters/local-targets.ts",
    "server/connections/integration/mysql-key-provider.ts",
    "server/connections/oauth/attempts.ts",
  ]);
});

test("creation workflows, persistence and provider adapters retain independent application boundaries", () => {
  const result = graph({
    "server/creation/outputs.ts":
      'import type {Navigation} from "../documents/files/navigation.js";import "./storage/repository.js";',
    "server/documents/files/navigation.ts": 'import "../../creation/contracts.js";export interface Navigation {}',
    "server/creation/storage/repository.ts": 'import "../document-tools.js";',
    "server/creation/document-tools.ts": 'import type {Engine} from "../../shared/engine/application-tools.js";',
    "shared/engine/application-tools.ts": "export interface Engine {}",
    "server/engines/application-tools/codex.ts": 'import "../../creation/contracts.js";',
    "server/creation/contracts.ts": "export {};",
    "server/creation/integration/document-output.ts":
      'import type {Navigation} from "../../documents/files/navigation.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map((row) => row.from + " -> " + row.to).sort()).toEqual(
    [
      "server/creation/outputs.ts -> server/creation/storage/repository.ts",
      "server/creation/outputs.ts -> server/documents/files/navigation.ts",
      "server/creation/storage/repository.ts -> server/creation/document-tools.ts",
      "server/documents/files/navigation.ts -> server/creation/contracts.ts",
      "server/engines/application-tools/codex.ts -> server/creation/contracts.ts",
    ].sort(),
  );
});
test("immutable version policies and native command ports do not select another format or concrete storage", () => {
  const result = graph({
    "server/packages/versions/registry.ts": 'import type {Theme} from "../../templates/native/ports.js";',
    "server/slides/templates/service.ts": 'import "../storage/registry.js";import "../../templates/native/service.js";',
    "server/slides/storage/registry.ts": "export {};",
    "server/templates/native/service.ts": "export {};",
    "server/templates/native/ports.ts": "export interface Theme {}",
  });
  expect(result.violations.map((v) => v.from + " -> " + v.to).sort()).toEqual(
    [
      "server/packages/versions/registry.ts -> server/templates/native/ports.ts",
      "server/slides/templates/service.ts -> server/slides/storage/registry.ts",
      "server/slides/templates/service.ts -> server/templates/native/service.ts",
    ].sort(),
  );
});
test("source ownership adapters have no template or native Office authority", () => {
  const result = graph({
    "server/packages/ownership/staged.ts": 'import type {Theme} from "../../templates/native/ports.js";',
    "server/packages/ownership/contracts.ts": 'import type {Slide} from "../../../shared/slides/contracts.js";',
    "server/templates/native/ports.ts": "export interface Theme {}",
    "shared/slides/contracts.ts": "export interface Slide {}",
  });
  expect(result.violations.map((row) => row.from).sort()).toEqual([
    "server/packages/ownership/contracts.ts",
    "server/packages/ownership/staged.ts",
  ]);
});
test("Office package primitives are independent of presentation features and installation authority", () => {
  const result = graph({
    "server/packages/opc/package.ts": 'import "../../slides/office/package.js";import "./xml.js";',
    "server/packages/opc/xml.ts": 'import type {Identity} from "../../templates/native/service.js";',
    "server/packages/opc/edit.ts": 'import type {Slide} from "../../../shared/slides/contracts.js";',
    "server/slides/office/package.ts": 'import "../../packages/opc/uris.js";',
    "server/packages/opc/uris.ts": 'import "../../../shared/packages/sources/contracts.js";',
    "server/templates/native/service.ts": "export interface Identity {}",
    "shared/packages/sources/contracts.ts": "export {};",
    "shared/slides/contracts.ts": "export interface Slide {}",
  });
  expect(result.violations.map((row) => row.from).sort()).toEqual([
    "server/packages/opc/edit.ts",
    "server/packages/opc/package.ts",
    "server/packages/opc/xml.ts",
  ]);
});
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function graph(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "panda-dependencies-"));
  directories.push(root);
  for (const [name, source] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return inspectDependencies(root);
}
test("active source services cannot depend on offline cutover orchestration", () => {
  const result = graph({
    "server/documents/service.ts": 'import "../content-migration/plan.js";',
    "server/publishing/integration/source.ts": 'import type {Plan} from "../../content-migration/plan.js";',
    "server/content-migration/cli.ts": 'import "./plan.js";',
    "server/content-migration/plan.ts": "export interface Plan {}",
  });
  expect(result.violations.map((row) => row.from).sort()).toEqual([
    "server/documents/service.ts",
    "server/publishing/integration/source.ts",
  ]);
});
test("runtime cycles are rejected while explicit type recursion is reported separately", () => {
  const runtime = graph({ "client/a.ts": 'import "./b.js";', "client/b.ts": 'void import("./a.js");' });
  expect(runtime.runtimeCycles).toEqual([["client/a.ts", "client/b.ts"]]);
  const types = graph({
    "client/a.ts": 'import type {B} from "./b.js";export interface A {b:B}',
    "client/b.ts": 'import type {A} from "./a.js";export interface B {a:A}',
  });
  expect(types.runtimeCycles).toEqual([]);
  expect(types.typeCycles).toHaveLength(1);
});
test("transport inversion and cross-runtime imports cannot pass as type-only dependencies", () => {
  const result = graph({
    "shared/value.ts": 'import type {Secret} from "../server/auth/session.js";',
    "server/auth/session.ts": "export type Secret=string;",
    "server/projects/store.js": 'import "../http/routes.js";',
    "server/http/routes.js": "export {};",
    "client/auth/view.js": 'import "../../server/auth/session.js";',
  });
  expect(result.violations).toHaveLength(3);
  expect(result.violations.map((row) => row.from).sort()).toEqual([
    "client/auth/view.js",
    "server/projects/store.js",
    "shared/value.ts",
  ]);
  const privateRoot = mkdtempSync(join(tmpdir(), "panda-private-import-"));
  directories.push(privateRoot);
  const source = join(privateRoot, "src");
  mkdirSync(join(source, "client", "auth"), { recursive: true });
  mkdirSync(join(source, "shared"));
  writeFileSync(join(privateRoot, "private.json"), '{"secret":"fixture-only"}');
  writeFileSync(join(source, "client", "auth", "view.ts"), 'import data from "../../../private.json";');
  writeFileSync(join(source, "shared", "portable.ts"), 'import type { Stats } from "node:fs";');
  const privateImports = inspectDependencies(source);
  expect(privateImports.missing).toHaveLength(1);
  expect(privateImports.violations).toHaveLength(1);
});
test("feature peers are injected and terminal workers cannot pull in the session owner", () => {
  const result = graph({
    "client/application/one.js": 'import "./two.js";export function assembleOne(){}',
    "client/application/two.js": "export function assembleTwo(){}",
    "server/terminal/worker.js": 'import "./session.js";',
    "server/terminal/session.js": "export {};",
    "client/conversation-history/repository.ts": 'import "./cache.js";',
    "client/conversation-history/cache.ts": "export {};",
  });
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/application/one.js", "client/application/two.js"],
    ["client/conversation-history/repository.ts", "client/conversation-history/cache.ts"],
    ["server/terminal/worker.js", "server/terminal/session.js"],
  ]);
});

test("publishing adapters cannot leak into document ownership or portable conversion", () => {
  const result = graph({
    "server/documents/service.ts": 'import "../publishing/service.js";',
    "server/publishing/service.ts": 'import "./adapters/x.js";',
    "server/publishing/adapters/x.ts": "export {};",
    "server/publishing/content/parse.ts": 'import "../adapters/x.js";',
    "server/publishing/store.ts": 'import "../documents/service.js";',
    "server/publishing/integration/feature.ts": 'import "../adapters/x.js";',
    "client/documents/editor.ts": 'import "../publishing/controller.js";',
    "client/publishing/controller.ts": "export {};",
  });
  expect(result.violations).toHaveLength(5);
  expect(result.violations.some((row) => row.from.includes("integration/"))).toBe(false);
});

test("publication storage stays independent of platform payloads and workflows", () => {
  const result = graph({
    "server/delivery/storage/schema.ts": 'import "../errors.js";',
    "server/delivery/storage/leases.ts": 'import "../worker.js";',
    "server/delivery/storage/effects.ts": 'import type { Payload } from "../../../shared/builds/contracts.js";',
    "server/delivery/errors.ts": "export {};",
    "server/delivery/worker.ts": "export {};",
    "shared/builds/contracts.ts": "export interface Payload {}",
  });
  expect(result.violations.map((item) => item.from).sort()).toEqual([
    "server/delivery/storage/effects.ts",
    "server/delivery/storage/leases.ts",
  ]);
});

test("OAuth consent and account services cannot import a platform adapter", () => {
  const result = graph({
    "server/connections/oauth/service.ts": 'import "../adapters/x/oauth.js";',
    "server/connections/accounts/service.ts": 'import "../adapters/x/oauth.js";',
    "server/connections/adapters/x/oauth.ts": 'import type {Provider} from "../../oauth/ports.js";',
    "server/connections/oauth/ports.ts": "export interface Provider {}",
  });
  expect(result.violations.map((item) => item.from).sort()).toEqual([
    "server/connections/accounts/service.ts",
    "server/connections/oauth/service.ts",
  ]);
});

test("storage descriptor and OAuth composition boundaries reject cross-domain imports", () => {
  const result = graph({
    "server/object-storage/registration.ts": 'import type { Descriptor } from "../plugins/storage-types.js";',
    "server/object-storage/browser.ts": 'import "../connections/oauth/http.js";',
    "server/connections/integration/runtime.ts": 'import "../../plugins/storage-types.js";',
    "server/plugins/storage-types.ts": "export interface Descriptor {}",
    "server/connections/oauth/http.ts": "export {};",
    "server/application/workspace.ts": 'import "../plugins/storage-types.js";',
  });
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["server/connections/integration/runtime.ts", "server/plugins/storage-types.ts"],
    ["server/object-storage/browser.ts", "server/connections/oauth/http.ts"],
    ["server/object-storage/registration.ts", "server/plugins/storage-types.ts"],
  ]);
});

test("plugin approval, persistence and presentation catalogs retain independent ownership", () => {
  const result = graph({
    "server/plugins/service.ts": 'import "./storage/repository.js";import "../documents/service.js";',
    "server/plugins/storage/repository.ts": 'import "../service.js";',
    "server/documents/service.ts": 'import "../plugins/service.js";',
    "server/plugins/integration/feature.ts": 'import "../storage/repository.js";import "../../documents/service.js";',
  });
  expect(result.violations).toHaveLength(5);
  expect(
    result.violations.filter((row) => row.from === "server/plugins/integration/feature.ts").map((row) => row.to),
  ).toEqual(["server/plugins/storage/repository.ts"]);
});

test("file document ownership, asynchronous HTTP ports and read-only legacy migration stay separate", () => {
  const result = graph({
    "server/documents/editor-port.ts": 'import type { Service } from "./files/service.js";',
    "server/documents/editor-routes.ts": 'import "./files/service.js";',
    "server/documents/files/service.ts":
      'import { Database } from "bun:sqlite";import "../document-repository.js";import "../../project-content/migration/legacy-documents.js";',
    "server/documents/document-repository.ts": "export {};",
    "server/project-content/migration/legacy-documents.ts": 'import { Database } from "bun:sqlite";',
    "server/project-content/store.ts": 'import "../documents/editor-routes.js";import { Database } from "bun:sqlite";',
  });
  expect(result.violations).toHaveLength(7);
  expect(result.violations.some((row) => row.from.includes("migration/"))).toBe(false);
  const valid = graph({
    "server/documents/editor-port.ts": 'import type { Source } from "../../shared/documents/source.js";',
    "shared/documents/source.ts": "export interface Source {}",
    "server/documents/editor-routes.ts": 'import type { Port } from "./editor-port.js";',
    "server/documents/files/application.ts": 'import "../editor-routes.js";import "../../project-content/project.js";',
    "server/project-content/project.ts": 'import type { Source } from "../../shared/documents/source.js";',
  });
  expect(valid.violations).toEqual([]);
});

test("file owners and delivery adapters can use filesystem durability without giving workflows platform access", () => {
  const result = graph({
    "server/fs/durability.ts": 'import "node:fs/promises"; import type { State } from "../../shared/state.js";',
    "shared/state.ts": "export interface State {}",
    "server/project-content/files.ts": 'import "../fs/durability.js";',
    "server/packages/uploads/files.ts": 'import "../../fs/durability.js";',
    "server/delivery/adapters/local-files.ts": 'import "../../fs/durability.js";',
    "server/delivery/service.ts": 'import "../fs/durability.js";',
  });
  expect(result.missing).toEqual([]);
  expect(result.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["server/delivery/service.ts", "server/fs/durability.ts"],
    ["server/fs/durability.ts", "shared/state.ts"],
  ]);
});

test("only the declared deployment gadget loader may import its absolute file URL dynamically", () => {
  const result = graph({
    "server/gadget/module-loader.ts": "void import(pathToFileURL(path).href);void import(unrelated);",
    "server/gadget/feature.ts": "void import(pathToFileURL(path).href);",
  });
  expect(result.deploymentImports).toEqual([
    { from: "server/gadget/module-loader.ts", policy: "administrator-configured-absolute-file" },
  ]);
  expect(result.unsupportedDynamicImports.sort()).toEqual([
    "server/gadget/feature.ts",
    "server/gadget/module-loader.ts",
  ]);
});

test("the architecture ratchet tracks exact import file and kind, domain edges and transitive server reachability", () => {
  const sources = {
    "server/database/select.ts": 'import type { Port } from "../harness/port.js";',
    "server/harness/port.ts": 'import "../database/select.js"; export interface Port {}',
  };
  const existing = graph(sources);
  const baseline = currentArchitectureBaseline(existing);
  expect(reviewArchitecture(existing, baseline)).toEqual([]);
  expect(existing.architecture.runtimeComponents).toEqual([]);
  expect(existing.architecture.allComponents).toEqual([["server/database", "server/harness"]]);
  const changed = graph({ ...sources, "server/database/select.ts": 'import port = require("../harness/port.js");' });
  expect(reviewArchitecture(changed, baseline).map(({ reason }) => reason)).toContain(
    "New prohibited import or domain cycle edge",
  );
  expect(reviewArchitecture(changed, baseline).map(({ reason }) => reason)).toContain(
    "Remove the resolved dependency exception",
  );
  const breached = graph({
    "server/main.ts": 'import "../gadget/system/server.js";',
    "gadget/system/server.ts": 'export { feature } from "../link.js";',
    "gadget/link.ts": 'export { feature } from "../client/view.js";',
    "client/view.ts": "export const feature = 0;",
    "server/computed.ts": 'require("./" + moduleName);',
  });
  expect(breached.architecture.serverClientPaths).toEqual([
    ["gadget/system/server.ts", "gadget/link.ts", "client/view.ts"],
  ]);
  expect(breached.unsupportedDynamicImports).toEqual(["server/computed.ts"]);
});

test("factory and nested callback debt is measured independently and cannot grow behind an exception", () => {
  const factory = (branches: number) => ({
    "client/factory.js": `export const build = () => host.mount(() => {${"if (condition) action();".repeat(branches)}});`,
  });
  const result = graph(factory(42));
  const baseline = currentArchitectureBaseline(result);
  expect(result.structure.functions.map(({ name }) => name)).toEqual(["build", "host.mount argument 1"]);
  expect(result.structure.violations.map(({ name }) => name)).toEqual(["host.mount argument 1"]);
  expect(reviewArchitecture(graph(factory(43)), baseline)).toEqual([
    expect.objectContaining({ metric: "complexity", before: 43, after: 44 }),
    expect.objectContaining({ metric: "totalComplexity", before: 43, after: 44 }),
  ]);
  expect(reviewArchitecture(graph(factory(39)), baseline)).toEqual([
    expect.objectContaining({ reason: "Remove the resolved structure exception" }),
  ]);
});

test("an edited baseline cannot grant new exceptions or increase original measurements", () => {
  const previous = { structure: { old: { lines: 301 } }, dependencies: ["existing type edge"] };
  expect(
    reviewBaselineChange(previous, {
      structure: { old: { lines: 300 } },
      dependencies: [],
    }),
  ).toEqual([]);
  expect(
    reviewBaselineChange(previous, {
      structure: { old: { lines: 302 }, added: { lines: 301 } },
      dependencies: ["new runtime edge"],
    }),
  ).toHaveLength(3);
});

test("nested Gadget browser entries belong to the browser even without host imports", () => {
  const result = graph({
    "gadget/system/new/server.ts": 'import "./client/index.js";',
    "gadget/system/new/client/index.ts": "export {};",
  });
  expect(result.architecture.serverClientPaths).toEqual([
    ["gadget/system/new/server.ts", "gadget/system/new/client/index.ts"],
  ]);
});

test("system Gadget registrations cannot reach host internals through a re-export or a lazy module", () => {
  const result = graph({
    "gadget/system/new/client.ts":
      'export type { Port } from "../../sdk/client/port.js"; export const load = () => import("../../sdk/client/link.js");',
    "gadget/sdk/client/port.ts": 'export type { Port } from "../../../client/creation/port.js";',
    "gadget/sdk/client/link.ts": 'export { view } from "../../../client/documents/view.js";',
    "client/creation/port.ts": "export interface Port {}",
    "client/documents/view.ts": "export const view = 1;",
    "gadget/sdk/server.ts": 'export { frame } from "./frame.js";',
    "gadget/sdk/frame.ts": "export const frame = 1;",
    "gadget/system/new/service.ts": 'import "../../other/client.js";',
    "gadget/other/client.ts": 'import "../../client/ui.js";',
    "client/ui.ts": "export {};",
  });
  expect(result.architecture.gadgetHostPaths).toEqual([
    ["gadget/system/new/client.ts", "gadget/sdk/client/port.ts", "client/creation/port.ts"],
    ["gadget/system/new/client.ts", "gadget/sdk/client/link.ts", "client/documents/view.ts"],
  ]);
  expect(result.architecture.serverClientPaths).toEqual([
    ["gadget/sdk/server.ts", "gadget/sdk/frame.ts"],
    ["gadget/system/new/service.ts", "gadget/other/client.ts", "client/ui.ts"],
  ]);
});

test("system Gadget clients use host views through ports and shared code stays platform neutral", () => {
  const sources = {
    "gadget/system/client/registry.ts": 'import type { Row } from "../layout.js";',
    "gadget/system/layout.ts": "export interface Row {}",
    "gadget/system/server/registry.ts": 'import type { Row } from "../layout.js";',
    "client/composition/workbench.ts": 'import "../composer/view.js"; import "../templates/covers.js";',
    "client/composer/view.ts": "export const view = 1;",
    "client/templates/covers.ts": "export const render = 1;",
  };
  expect(graph(sources).architecture.gadgetHostPaths).toEqual([]);

  const result = graph({
    ...sources,
    "gadget/system/client/registry.ts": 'import "../../../client/composer/view.js"; import "./bridge.js";',
    "gadget/system/client/bridge.ts": 'import "../server/registry.js";',
    "client/composition/workbench.ts": 'export const load = () => import("../../shared/gadget-service.js");',
    "shared/gadget-service.ts": 'export type { Result } from "../gadget/system/server/action.js";',
    "gadget/system/server/action.ts": "export interface Result {}",
    "gadget/system/layout.ts": 'import "../../client/templates/covers.js";',
  });
  expect(result.architecture.gadgetHostPaths).toEqual(
    expect.arrayContaining([
      ["gadget/system/client/registry.ts", "client/composer/view.ts"],
      ["gadget/system/layout.ts", "client/templates/covers.ts"],
      ["gadget/system/client/bridge.ts", "gadget/system/server/registry.ts"],
      ["client/composition/workbench.ts", "shared/gadget-service.ts", "gadget/system/server/action.ts"],
    ]),
  );
});

test("document authoring consumes injected ports without reaching host features through a barrel or loader", () => {
  const sources = {
    "client/composition/document-authoring.ts":
      'import "../documents/authoring.js"; import "../creation/controller.js";',
    "client/documents/authoring.ts": 'import type { Port } from "../../shared/authoring.js";',
    "shared/authoring.ts": "export interface Port {}",
    "client/creation/controller.ts": "export const panel = 1;",
    "client/templates/catalog.ts": "export const catalog = 1;",
  };
  expect(graph(sources).architecture.documentFeaturePaths).toEqual([]);

  const result = graph({
    ...sources,
    "client/documents/authoring.ts": 'import "../bridge/load.js";',
    "client/bridge/load.ts": 'export const load = () => import("./barrel.js");',
    "client/bridge/barrel.ts":
      'export { panel } from "../creation/controller.js"; export { catalog } from "../templates/catalog.js";',
  });
  expect(result.architecture.documentFeaturePaths).toEqual([
    [
      "client/documents/authoring.ts",
      "client/bridge/load.ts",
      "client/bridge/barrel.ts",
      "client/creation/controller.ts",
    ],
    [
      "client/documents/authoring.ts",
      "client/bridge/load.ts",
      "client/bridge/barrel.ts",
      "client/templates/catalog.ts",
    ],
  ]);
});

test("publication assembly owns the shared native session across delivery and connection repositories", () => {
  const sources = {
    "server/application/database/publication-persistence.ts":
      'import "../../connections/credentials/mysql-repository.js"; import "../../delivery/mysql-repository.js";',
    "server/connections/credentials/mysql-repository.ts": "export {};",
    "server/delivery/mysql-repository.ts": "export {};",
  };
  expect(graph(sources).architecture.debt).toEqual([]);

  const result = graph({
    ...sources,
    "server/delivery/mysql-repository.ts": 'import "../connections/credentials/mysql-repository.js";',
  });
  expect(result.architecture.debt).toContain(
    JSON.stringify([
      "DEP-05",
      "server/delivery/mysql-repository.ts",
      "server/connections/credentials/mysql-repository.ts",
      "runtime",
    ]),
  );
});

test("HTTP infrastructure receives feature routes from application assembly", () => {
  const sources = {
    "server/application/dispatch.ts": 'import "../http/router.js"; import "./project-http-routes.js";',
    "server/application/project-http-routes.ts": 'import "../projects/service.js"; import "../http/router.js";',
    "server/projects/service.ts": "export interface Project {}",
    "server/http/router.ts": 'import "../security/request-bytes.js";',
    "server/security/request-bytes.ts": "export {};",
  };
  expect(graph(sources).architecture.debt).toEqual([]);

  const result = graph({
    ...sources,
    "server/http/router.ts": 'export type { Project } from "../projects/service.js";',
  });
  expect(result.architecture.debt).toContain(
    JSON.stringify(["DEP-05", "server/http/router.ts", "server/projects/service.ts", "type"]),
  );
  expect(result.architecture.dependencyViolations).toContainEqual(
    expect.objectContaining({ ruleId: "DEP-05.http-features", kind: "type" }),
  );
  const indirect = graph({
    ...sources,
    "server/security/request-bytes.ts": 'export const load = () => import("../projects/service.js");',
  });
  expect(indirect.architecture.httpFeaturePaths).toEqual([
    ["server/http/router.ts", "server/security/request-bytes.ts", "server/projects/service.ts"],
  ]);
  expect(indirect.architecture.pathViolations).toContainEqual(
    expect.objectContaining({
      ruleId: "DEP-05.http-features",
      path: ["server/http/router.ts", "server/security/request-bytes.ts", "server/projects/service.ts"],
    }),
  );
});

test("creative assets cannot depend on content-source queries or creation workflows", () => {
  const sources = {
    "server/application/file-content.ts":
      'import "../creative/assets/reader.js"; import "../content-sources/reader.js";',
    "server/creative/assets/reader.ts": "export {};",
    "server/content-sources/reader.ts": 'import "../creative/assets/reader.js";',
    "server/creation/service.ts": "export interface Creation {}",
  };
  expect(graph(sources).violations).toEqual([]);

  const breach = graph({
    ...sources,
    "server/creative/assets/reader.ts":
      'import type { Creation } from "../../creation/service.js"; export const sources = () => import("../../content-sources/reader.js");',
  });
  expect(breach.violations.map(({ from, to, kind }) => [from, to, kind]).sort()).toEqual([
    ["server/creative/assets/reader.ts", "server/content-sources/reader.ts", "dynamic"],
    ["server/creative/assets/reader.ts", "server/creation/service.ts", "type"],
  ]);
});

test("document worker scaffold owns theme verification and injects its results into engines", () => {
  const sources = {
    "document-worker/main.ts": 'import "./scaffold.js";',
    "document-worker/scaffold.ts": 'import "./themes/profile.js"; import "./engines/hexo.js";',
    "document-worker/engines/hexo.ts": 'import type { Workspace } from "./workspace.js";',
    "document-worker/engines/workspace.ts": "export interface Workspace {}",
    "document-worker/themes/profile.ts": 'import type { Build } from "../../shared/builds/input.js";',
    "shared/builds/input.ts": "export interface Build {}",
  };
  expect(graph(sources).violations).toEqual([]);

  const breach = graph({
    ...sources,
    "document-worker/engines/hexo.ts":
      'export const load = () => import("../scaffold.js"); import type { Theme } from "../themes/profile.js";',
    "document-worker/themes/profile.ts": 'export { load } from "../engines/hexo.js";',
  });
  expect(breach.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["document-worker/engines/hexo.ts", "document-worker/scaffold.ts"],
    ["document-worker/engines/hexo.ts", "document-worker/themes/profile.ts"],
    ["document-worker/themes/profile.ts", "document-worker/engines/hexo.ts"],
  ]);
});

test("only build runtime roots can select the installed theme codec", () => {
  const sources = {
    "shared/build-theme-integration/trusted.ts": 'import "../plugins/package.js"; export const codec = 1;',
    "shared/plugins/package.ts": "export {};",
    "shared/builds/input.ts": 'import "../build-protocol/theme.js";',
    "shared/build-protocol/theme.ts": "export {};",
    "executor/main.ts": 'import "../shared/build-theme-integration/trusted.js";',
    "document-worker/main.ts": 'import "../shared/build-theme-integration/trusted.js";',
  };
  const clean = graph(sources);
  expect(clean.architecture.buildThemeHostPaths).toEqual([]);
  expect(clean.violations).toEqual([]);

  const breach = graph({
    ...sources,
    "shared/builds/input.ts": 'import "../facade.js";',
    "shared/facade.ts": 'export { codec } from "./build-theme-integration/trusted.js";',
    "document-worker/scaffold.ts": 'import "../shared/build-theme-integration/trusted.js";',
    "executor/http.ts": 'import "../shared/build-theme-integration/trusted.js";',
  });
  expect(breach.architecture.buildThemeHostPaths).toEqual([
    ["shared/builds/input.ts", "shared/facade.ts", "shared/build-theme-integration/trusted.ts"],
  ]);
  expect(breach.violations.map(({ from }) => from).sort()).toEqual([
    "document-worker/scaffold.ts",
    "executor/http.ts",
    "shared/facade.ts",
  ]);
});

test("Harness and creation can share neutral runtime clients without coupling through feature facades", () => {
  const sources = {
    "client/creation/controller.ts": 'import "../runtime-models/field.js";',
    "client/harness/controller.ts": 'import "../runtime-models/field.js";',
    "client/runtime-models/field.ts": 'import "../runtime-access/request.js";',
    "client/runtime-access/request.ts": "export {};",
    "client/settings-pages/executor.ts": "export {};",
    "client/composition/harness.ts": 'import "../creation/controller.js"; import "../harness/controller.js";',
  };
  expect(graph(sources).architecture.runtimeCrossFeaturePaths).toEqual([]);
  const bad = graph({
    ...sources,
    "client/runtime-access/request.ts": 'import "../settings-pages/executor.js";',
    "client/settings-pages/executor.ts": 'export type { Port } from "../harness/controller.js";',
  });
  expect(bad.architecture.runtimeCrossFeaturePaths).toEqual([
    [
      "client/creation/controller.ts",
      "client/runtime-models/field.ts",
      "client/runtime-access/request.ts",
      "client/settings-pages/executor.ts",
      "client/harness/controller.ts",
    ],
    ["client/runtime-access/request.ts", "client/settings-pages/executor.ts", "client/harness/controller.ts"],
  ]);
});

test("shared UI and feature settings use contracts without reaching into page assembly", () => {
  const sources = {
    "client/application/settings.ts": 'import "../settings-pages/lazy.js";',
    "client/composition/tools.js": 'import "../settings-pages/lazy.js";',
    "client/settings-pages/lazy.ts": 'import "./runtime.js";',
    "client/settings-pages/runtime.ts": 'import "../database/settings.js"; export interface Mount {}',
    "client/globals.d.ts": 'export type { Mount } from "./settings-pages/runtime.js";',
    "client/database/settings.ts": 'import "../ui/lifetime.js";',
    "client/ui/lifetime.ts": 'import "../core/timer.js";',
    "client/core/timer.ts": "export {};",
  };
  expect(graph(sources).violations).toEqual([]);
  const breach = graph({
    ...sources,
    "client/ui/lifetime.ts": 'import "../database/settings.js";',
    "client/database/settings.ts": 'import type { Mount } from "../settings-pages/runtime.js";',
  });
  expect(breach.violations.map(({ from, to }) => [from, to]).sort()).toEqual([
    ["client/database/settings.ts", "client/settings-pages/runtime.ts"],
    ["client/ui/lifetime.ts", "client/database/settings.ts"],
  ]);
});

test("navigation policy consumes path contracts without depending on feature controllers", () => {
  const sources = {
    "shared/navigation.ts": "export {};",
    "client/navigation/route.ts": 'import "../../shared/navigation.js";',
    "client/workbench/routing.ts": 'import "../navigation/route.js"; export interface ReadPort {}',
  };
  expect(graph(sources).violations).toEqual([]);
  const breach = graph({
    ...sources,
    "client/navigation/route.ts": 'import type { ReadPort } from "../workbench/routing.js";',
  });
  expect(breach.violations.map(({ from, to }) => [from, to])).toEqual([
    ["client/navigation/route.ts", "client/workbench/routing.ts"],
  ]);
});

test("shared feature consumers cannot reintroduce reverse dependencies through type imports", () => {
  const sources = {
    "shared/session-skills.ts": 'import type { SkillSelection } from "./skills/contracts.js";',
    "shared/skills/contracts.ts": "export interface SkillSelection {}",
    "shared/engine/session-reference.ts": "export interface SessionReference {}",
    "shared/harness/runtime-selection.ts": 'import type { SessionReference } from "../engine/session-reference.js";',
    "shared/documents/rich-body.ts": "export interface RichBody {}",
    "shared/editorial/document-action.ts": 'import type { RichBody } from "../documents/rich-body.js";',
    "shared/publication-protocol/formats.ts": "export type PublicationFormat = 'html';",
    "shared/templates/catalog.ts": 'import type { PublicationFormat } from "../publication-protocol/formats.js";',
    "shared/skill-workspace/model.ts": 'import "../templates/catalog.js";',
    "shared/presentation/templates.ts": 'import type { PublicationFormat } from "../publication-protocol/formats.js";',
    "shared/publishing/content.ts": 'import "../presentation/templates.js";',
  };
  const baseline = currentArchitectureBaseline(graph(sources));
  expect(baseline.dependencies).toEqual([]);
  const breach = graph({
    ...sources,
    "shared/session-skills.ts": 'import type { RichBody } from "./documents/rich-body.js";',
    "shared/engine/session-reference.ts": 'export type { Runtime } from "../harness/runtime-selection.js";',
    "shared/documents/rich-body.ts": 'export type { Action } from "../editorial/document-action.js";',
    "shared/templates/catalog.ts": 'export type { SkillWorkspace } from "../skill-workspace/model.js";',
    "shared/presentation/templates.ts": 'export type { Content } from "../publishing/content.js";',
    "shared/publication-protocol/formats.ts": 'export type { SkillSelection } from "../skills/contracts.js";',
  });
  const edges = reviewArchitecture(breach, baseline).map(({ key }) => JSON.parse(key!));
  expect(
    edges
      .filter(([rule]) => rule === "DEP-08")
      .map(([, from]) => from)
      .sort(),
  ).toEqual([
    "shared/documents/rich-body.ts",
    "shared/engine/session-reference.ts",
    "shared/presentation/templates.ts",
    "shared/publication-protocol/formats.ts",
    "shared/session-skills.ts",
    "shared/templates/catalog.ts",
  ]);
});

test("database infrastructure has no reverse imports into features, authorization or application wiring", () => {
  const result = graph({
    "server/database/provider.ts":
      'import type { Port } from "../auth/port.js"; import "../application/database/bootstrap.js";',
    "server/auth/port.ts": "export interface Port {}",
    "server/application/database/bootstrap.ts": 'import "../source.js";',
    "server/application/source.ts": "export {};",
    "server/main.ts": 'import "./application/database/bootstrap.js";',
    "server/documents/store.ts": 'import "../database/provider.js";',
  });
  expect(result.violations.filter(({ from }) => from === "server/database/provider.ts")).toHaveLength(2);
  expect(result.violations.every(({ ruleId }) => ruleId === "DEP-01.database-feature")).toBe(true);
  expect(result.architecture.dependencyViolations.every(({ ruleId }) => ruleId === "DEP-01.database-feature")).toBe(
    true,
  );
  expect(result.violations.some(({ from }) => from === "server/main.ts" || from === "server/documents/store.ts")).toBe(
    false,
  );
});

test("project memory core cannot reacquire an adapter through a neutral import", () => {
  const sources = {
    "server/project-memory/service.ts": 'import "../security/bridge.js";',
    "server/security/bridge.ts": "export {};",
    "server/project-memory/integration/preview.ts": 'import "../service.js";',
  };
  expect(graph(sources).architecture.projectMemoryAdapterPaths).toEqual([]);
  const breach = graph({
    ...sources,
    "server/security/bridge.ts": 'export const load = () => import("../project-memory/integration/preview.js");',
  });
  expect(breach.architecture.projectMemoryAdapterPaths).toEqual([
    ["server/project-memory/service.ts", "server/security/bridge.ts", "server/project-memory/integration/preview.ts"],
  ]);
});

test("project memory cannot reach a host implementation through a type-only neutral bridge", () => {
  const breach = graph({
    "server/project-memory/service.ts":
      'import type { Port } from "../text-index/bridge.js"; export type Input = Port;',
    "server/text-index/bridge.ts": 'export type { Port } from "../materials/host.js";',
    "server/materials/host.ts": "export interface Port {}",
  });
  expect(breach.architecture.projectMemoryAdapterPaths).toEqual([
    ["server/project-memory/service.ts", "server/text-index/bridge.ts", "server/materials/host.ts"],
  ]);
  expect(breach.violations.map(({ from }) => from)).toContain("server/text-index/bridge.ts");
});

test("reachability keeps the first shortest witness among roots", () => {
  const { edges } = graph({
    "server/http/a.ts": 'import "../security/bridge.js"; import "../projects/independent.js";',
    "server/http/z.ts": 'import "./a.js"; import type { Port } from "../security/bridge.js";',
    "server/security/bridge.ts": 'export type { Port } from "../projects/service.js";',
    "server/projects/service.ts": "export interface Port {}",
    "server/projects/independent.ts": "export {};",
  });
  const modules = [
    "server/http/z.ts",
    "server/http/a.ts",
    "server/security/bridge.ts",
    "server/projects/service.ts",
    "server/projects/independent.ts",
  ];
  const architecture = inspectArchitecture(modules, edges, () => []);
  expect(architecture.httpFeaturePaths).toEqual([
    ["server/http/a.ts", "server/projects/independent.ts"],
    ["server/http/z.ts", "server/security/bridge.ts", "server/projects/service.ts"],
  ]);
});

test("project memory reachability stops at the forbidden adapter before external features", () => {
  const result = graph({
    "server/project-memory/core.ts": 'import type { Source } from "./integration/adapter.js";',
    "server/project-memory/integration/adapter.ts": 'export type { Source } from "../../materials/store.js";',
    "server/materials/store.ts": "export interface Source {}",
  });
  expect(result.violations).toContainEqual(
    expect.objectContaining({ ruleId: "DEP-03.project-memory-adapter", kind: "type" }),
  );
  expect(result.architecture.dependencyViolations.some(({ ruleId }) => ruleId === "DEP-03.project-memory-core")).toBe(
    false,
  );
  const path = ["server/project-memory/core.ts", "server/project-memory/integration/adapter.ts"];
  expect(result.architecture.projectMemoryAdapterPaths).toEqual([path]);
  expect(result.architecture.pathViolations).toContainEqual(
    expect.objectContaining({ ruleId: "DEP-03.project-memory-core", path }),
  );
});

test("Harness and Project Memory must use neutral contracts instead of owning each other's behavior", () => {
  const result = graph({
    "server/harness/runtime.ts": 'import type { Memory } from "../project-memory/service.js";',
    "server/project-memory/service.ts": 'import "../harness/history.js"; export interface Memory {}',
    "server/harness/history.ts": "export {};",
    "server/conversation-history/ports.ts": 'import type { RecordTransaction } from "../storage-records/contracts.js";',
    "server/storage-records/contracts.ts": "export interface RecordTransaction {}",
  });
  expect(result.violations.map(({ from }) => from).sort()).toEqual([
    "server/harness/runtime.ts",
    "server/project-memory/service.ts",
  ]);
  expect(result.violations.map(({ ruleId }) => ruleId).sort()).toEqual([
    "DEP-02.harness-project-memory",
    "DEP-02.project-memory-harness",
  ]);
});

test("the browser bridge consumes conversation ports without importing native engines", () => {
  const sources = {
    "server/bridge/shared-session-routes.ts": 'import type { SessionHistory } from "../conversation-history/ports.js";',
    "server/conversation-history/ports.ts": "export interface SessionHistory {}",
    "server/engines/installed.ts": 'import "../bridge/shared-session-routes.js"; export type Engine = object;',
  };
  expect(graph(sources).architecture.debt).toEqual([]);

  const result = graph({
    ...sources,
    "server/bridge/shared-session-routes.ts": 'import type { Engine } from "../engines/installed.js";',
  });
  expect(result.architecture.debt).toContain(
    JSON.stringify(["DEP-05", "server/bridge/shared-session-routes.ts", "server/engines/installed.ts", "type"]),
  );
  expect(result.architecture.bridgeEnginePaths).toEqual([
    ["server/bridge/shared-session-routes.ts", "server/engines/installed.ts"],
  ]);
  const indirect = graph({
    ...sources,
    "server/conversation-history/ports.ts": 'export type { Engine } from "../engines/installed.js";',
  });
  expect(indirect.architecture.bridgeEnginePaths).toEqual([
    ["server/bridge/shared-session-routes.ts", "server/conversation-history/ports.ts", "server/engines/installed.ts"],
  ]);
});
