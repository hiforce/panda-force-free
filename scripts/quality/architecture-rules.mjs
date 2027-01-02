import { externalImportRules, localImportRules, moduleLocationRules } from "./direct-import-rules.mjs";

/**
 * @typedef {import("./direct-import-rules.mjs").PathSelector} PathSelector
 * @typedef {import("./direct-import-rules.mjs").ImportRuleMatchContext} ImportRuleMatchContext
 * @typedef {import("./direct-import-rules.mjs").ArchitectureRuleScope} ArchitectureRuleScope
 * @typedef {import("./direct-import-rules.mjs").ArchitectureRule} ArchitectureRule
 * @typedef {{ from: string; to?: string; kind?: string; specifier?: string }} ImportSubject
 * @typedef {ImportSubject & { ruleId: string; reason: string }} ImportViolation
 * @typedef {ImportSubject & { ruleId: string; exemptionId: string; reason: string }} ImportExemption
 * @typedef {{ violations: ImportViolation[]; importExemptions: ImportExemption[] }} ImportBoundaryResult
 * @typedef {{
 *   id: string;
 *   reason: string;
 *   from: string | string[] | undefined;
 *   to: string | string[] | undefined;
 *   when: string | string[] | undefined;
 *   pathTo: string | string[] | undefined;
 *   exemptions?: DescribedRule[];
 *   [key: string]: unknown;
 * }} DescribedRule
 */

const projectMemoryCore = /^server\/project-memory\/(?!integration\/)/;
const projectMemoryAdapters = /^server\/project-memory\/integration\//;
const projectMemoryExternal =
  /^server\/(?!project-memory\/|database\/|storage-records\/|conversation-history\/|text-index\/|security\/|i18n\/|http\/)/;
const clientHarness = /^client\/harness\//;
const clientCreation = /^client\/creation\//;
const systemGadgetClient = /^gadget\/system\/client\//;
const systemGadgetServer = /^gadget\/system\/server\//;

export const gadgetBrowser =
  /^gadget\/(?:sdk|system)\/(?:[^/]+\/)*client(?:\.[cm]?[jt]sx?$|\/)|^gadget\/system\/composer\/host\.ts$/;
export const gadgetServer =
  /^gadget\/(?:sdk|system)\/(?:[^/]+\/)*server(?:\.[cm]?[jt]sx?$|\/)|^gadget\/system\/(?:integration|[^/]+\/service)\.ts$/;

/** @param {string} path */
const isServerRuntime = (path) => path.startsWith("server/") || gadgetServer.test(path);
/** @param {string} path */
const isBrowserRuntime = (path) =>
  path.startsWith("client/") || gadgetBrowser.test(path) || path === "gadget/sdk/frame.ts";

/**
 * @param {string} id
 * @param {PathSelector} from
 * @param {PathSelector} to
 * @param {string} reason
 * @param {ArchitectureRuleScope} checks
 * @returns {ArchitectureRule}
 */
function rule(id, from, to, reason, checks) {
  return { id, from, to, reason, ...checks };
}

/** Boundary definitions govern runtime, type and lazy imports. A baseline key retains its published DEP family. */
const graphRules = [
  rule("twin.isolation", /^(?!ai-twin\/)/, /^ai-twin\//, "Private extensions cannot enter application modules", {
    reportDirect: true,
  }),
  rule(
    "twin.dependencies",
    /^ai-twin\//,
    /^(?!ai-twin\/|ai-core\/index\.ts$)/,
    "Extensions can only import the public core root",
    { reportDirect: true },
  ),
  rule(
    "browser.surface",
    /^ai-core\/browser\.ts$/,
    /^(?!ai-core\/(?:attachments\/(?:input|upload)|context\/budget|conversation\/(?:events|timeline)|internal\/utf8)\.ts$)/,
    "Only browser-safe primitives may be re-exported",
    { reportDirect: true },
  ),
  rule(
    "ai-core.module",
    /^ai-core\/(?!(?:index|browser)\.ts$)/,
    /^ai-core\//,
    "AI Core modules cannot import the root or undeclared peer modules",
    {
      reportDirect: true,
      when: ({ from, to, kind }) => {
        const source = from.split("/")[1];
        const target = to.split("/")[1];
        if (from === "ai-core/harness/control.ts" && to === "ai-core/memory/candidates.ts") return false;
        if (from === "ai-core/harness/answer-evidence.ts" && to === "ai-core/context/evidence.ts" && kind === "type")
          return false;
        if (source === target && from !== to) return false;
        if (
          to === "ai-core/internal/utf8.ts" &&
          ["context", "conversation", "harness", "memory", "persona"].includes(source)
        )
          return false;
        if (from === "ai-core/harness/recall.ts" && to === "ai-core/conversation/history.ts") return false;
        if (from === "ai-core/harness/recall.ts" && kind === "type" && to === "ai-core/conversation/events.ts")
          return false;
        if (from === "ai-core/context/budget.ts" && to === "ai-core/usage/contracts.ts") return false;
        if (kind !== "type") return true;
        if (/^ai-core\/harness\/model\/(decoder|receipt)\.ts$/.test(from) && to === "ai-core/usage/contracts.ts")
          return false;
        if (from === "ai-core/conversation/events.ts" && to === "ai-core/attachments/upload.ts") return false;
        return !(from === "ai-core/harness/progress.ts" && to === "ai-core/conversation/events.ts");
      },
    },
  ),
  rule(
    "ai-core.public-api",
    /^(?!ai-core\/)/,
    /^ai-core\/(?!(?:index|browser)\.ts$)/,
    "Product adapters must use the same public entry point as package consumers",
    {
      reportDirect: true,
    },
  ),
  rule("ai-core.product-import", /^ai-core\//, /^(?!ai-core\/)/, "AI Core must not depend on product code", {
    reportDirect: true,
  }),
  rule(
    "DEP-01.database-feature",
    /^server\/database\//,
    /^server\/(?!database\/)/,
    "Database infrastructure cannot select application services, HTTP, identity or business repositories",
    { baselineFamily: "DEP-01", reportDirect: true },
  ),
  rule(
    "DEP-02.harness-project-memory",
    /^server\/harness\//,
    /^server\/project-memory\//,
    "Harness and Project Memory share conversation contracts through application composition",
    { baselineFamily: "DEP-02", reportDirect: true },
  ),
  rule(
    "DEP-02.project-memory-harness",
    /^server\/project-memory\//,
    /^server\/harness\//,
    "Harness and Project Memory share conversation contracts through application composition",
    { baselineFamily: "DEP-02", reportDirect: true },
  ),
  rule(
    "DEP-03.project-memory-adapter",
    projectMemoryCore,
    projectMemoryAdapters,
    "Project Memory uses owned ports without importing its transport or runtime adapters",
    { reportDirect: true },
  ),
  rule(
    "DEP-03.project-memory-core",
    projectMemoryCore,
    projectMemoryExternal,
    "Project Memory core cannot reach external features or its runtime adapters",
    {
      baselineFamily: "DEP-03",
      pathGroup: "projectMemoryAdapterPaths",
      pathTo: [projectMemoryAdapters, projectMemoryExternal],
    },
  ),
  rule(
    "DEP-04.gadget-feature",
    /^gadget\/system\//,
    /^client\/(?:creation|documents|creative|composer|templates)\//,
    "System gadgets consume host feature capabilities through their SDK ports",
    { baselineFamily: "DEP-04", pathGroup: "gadgetHostPaths" },
  ),
  rule(
    "DEP-04.gadget-client-server",
    systemGadgetClient,
    systemGadgetServer,
    "System gadget clients cannot import system gadget server implementations",
    { baselineFamily: "DEP-04" },
  ),
  rule(
    "DEP-05.application-engines-harness",
    /^server\/engines\/application-tools\//,
    /^server\/harness\//,
    "Application engine adapters consume runtime ports without selecting the Harness feature",
    { baselineFamily: "DEP-05" },
  ),
  rule(
    "DEP-05.bridge-engines",
    /^server\/bridge\//,
    /^server\/engines\//,
    "Browser bridges consume conversation ports without importing native engines",
    { baselineFamily: "DEP-05", pathGroup: "bridgeEnginePaths" },
  ),
  rule(
    "DEP-05.storage-connections-plugins",
    /^server\/(?:connections|object-storage)\//,
    /^server\/plugins\//,
    "Connection and storage services receive installed descriptor contracts through application composition",
    { baselineFamily: "DEP-05", reportDirect: true },
  ),
  rule(
    "DEP-05.object-storage-connections",
    /^server\/object-storage\//,
    /^server\/connections\//,
    "Object storage consumes neutral OAuth transport and credential contracts rather than connection internals",
    { baselineFamily: "DEP-05", reportDirect: true },
  ),
  rule(
    "DEP-05.object-storage-creative",
    /^server\/object-storage\//,
    /^server\/creative\//,
    "Object storage cannot select a creative asset implementation",
    { baselineFamily: "DEP-05" },
  ),
  rule(
    "DEP-05.document-files-sources",
    /^server\/documents\/files\//,
    /^server\/(?:creative|content-sources)\//,
    "File document storage receives content-source and creative capabilities through ports",
    { baselineFamily: "DEP-05" },
  ),
  rule(
    "DEP-05.bots-office-package",
    /^server\/bots\//,
    /^server\/packages\/opc\//,
    "Bots consume material-reader ports without selecting Office package primitives",
    { baselineFamily: "DEP-05" },
  ),
  rule(
    "DEP-05.http-features",
    /^server\/http\//,
    /^server\/(?!http\/|i18n\/|security\/)/,
    "HTTP infrastructure receives feature routes from application assembly",
    { baselineFamily: "DEP-05", pathGroup: "httpFeaturePaths" },
  ),
  rule(
    "DEP-05.delivery-connection-storage",
    /^server\/delivery\//,
    /^server\/connections\/(?:accounts|credentials|oauth|storage)\/(?:mysql-)?(?:repository|attempts|connections)\.ts$/,
    "Delivery consumes authorized connection ports instead of selecting connection repositories",
    { baselineFamily: "DEP-05" },
  ),
  rule(
    "DEP-07.document-authoring-host",
    /^client\/documents\//,
    /^client\/(?:creative|creation|knowledge|templates)\//,
    "Document authoring receives host feature capabilities through injected ports",
    { baselineFamily: "DEP-07", pathGroup: "documentFeaturePaths" },
  ),
  rule(
    "DEP-08.builds-plugins",
    /^shared\/builds\//,
    /^shared\/plugins\//,
    "Shared build contracts do not depend on plugin contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.plugins-builds",
    /^shared\/plugins\//,
    /^shared\/builds\//,
    "Shared plugin contracts do not depend on build contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.presentation-locales",
    /^shared\/presentation\//,
    /\/locales\/.*\.json$/,
    "Shared presentation contracts cannot load locale data",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.shared-root-feature",
    /^shared\/[^/]+$/,
    /^shared\/(?:documents|templates|skill-workspace|engine|harness|creation)\//,
    "Shared root primitives cannot re-export feature contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.engine-feature",
    /^shared\/engine\//,
    /^shared\/(?:harness|creation)\//,
    "Shared engine contracts cannot depend on Harness or Creation",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.documents-feature",
    /^shared\/documents\//,
    /^shared\/(?:editorial|templates|skill-workspace)\//,
    "Shared document contracts cannot depend on editorial, template or skill workspace contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.templates-skill-workspace",
    /^shared\/templates\//,
    /^shared\/skill-workspace\//,
    "Shared template contracts cannot depend on skill workspace contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.presentation-publishing",
    /^shared\/(?:presentation|plugins|templates)\//,
    /^shared\/publishing\//,
    "Shared presentation, plugin and template contracts use the neutral publication protocol",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "DEP-08.publication-protocol",
    /^shared\/publication-protocol\//,
    /^(?!shared\/publication-protocol\/)/,
    "The publication protocol cannot depend on external application or feature contracts",
    { baselineFamily: "DEP-08" },
  ),
  rule(
    "RUNTIME.server-browser",
    isServerRuntime,
    isBrowserRuntime,
    "Server runtime modules cannot reach browser implementations",
    { pathGroup: "serverClientPaths" },
  ),
  rule(
    "RUNTIME.browser-system-gadget-server",
    isBrowserRuntime,
    systemGadgetServer,
    "Browser runtime modules cannot reach system gadget server implementations",
    { pathGroup: "gadgetHostPaths" },
  ),
  rule(
    "RUNTIME.system-gadget-client-host",
    systemGadgetClient,
    (path) => path.startsWith("server/") || (gadgetServer.test(path) && !systemGadgetServer.test(path)),
    "System gadget clients cannot reach server host implementations",
    { pathGroup: "gadgetHostPaths" },
  ),
  rule(
    "RUNTIME.system-gadget-shared-host",
    (path) => path.startsWith("gadget/system/") && !gadgetBrowser.test(path) && !gadgetServer.test(path),
    (path) => isServerRuntime(path) || isBrowserRuntime(path),
    "Shared system gadget modules cannot reach server or browser implementations",
    { pathGroup: "gadgetHostPaths" },
  ),
  rule(
    "RUNTIME.harness-creation",
    clientHarness,
    clientCreation,
    "Browser Harness reaches Creation through composed ports",
    { pathGroup: "runtimeCrossFeaturePaths" },
  ),
  rule(
    "RUNTIME.creation-harness",
    clientCreation,
    clientHarness,
    "Browser Creation reaches Harness through composed ports",
    { pathGroup: "runtimeCrossFeaturePaths" },
  ),
  rule(
    "RUNTIME.access-feature",
    /^client\/(?:runtime-models|runtime-access)\//,
    [clientHarness, clientCreation],
    "Runtime model and access primitives cannot reach browser feature implementations",
    { pathGroup: "runtimeCrossFeaturePaths" },
  ),
  rule(
    "RUNTIME.build-theme-host",
    /^shared\/(?:builds|build-protocol)\//,
    /^shared\/(?:plugins|build-theme-integration)\//,
    "Neutral build contracts cannot reach installed theme integration or plugin contracts",
    { pathGroup: "buildThemeHostPaths" },
  ),
];

/**
 * @param {PathSelector | undefined} selector
 * @param {string} path
 * @returns {boolean}
 */
export function matchesPath(selector, path) {
  if (!selector) return false;
  if (typeof selector === "string") return path === selector;
  if (Array.isArray(selector)) return selector.some((entry) => matchesPath(entry, path));
  return typeof selector === "function" ? selector(path) : /** @type {RegExp} */ (selector).test(path);
}

/**
 * @param {ArchitectureRule} rule
 * @param {string} from
 * @param {string} to
 */
export function matchesEdge(rule, from, to) {
  return matchesPath(rule.from, from) && matchesPath(rule.to, to);
}

const projectImportRules = localImportRules(graphRules.filter(({ reportDirect }) => reportDirect));
export const architectureRules = [
  ...new Set([...graphRules, ...projectImportRules, ...externalImportRules, ...moduleLocationRules]),
];

/**
 * @param {ArchitectureRule} rule
 * @param {ImportRuleMatchContext} context
 */
function matchesImportScope(rule, { from, to, kind, features }) {
  return (
    (!rule.from || matchesPath(rule.from, from)) &&
    (!rule.to || matchesPath(rule.to, to)) &&
    (!rule.kinds || rule.kinds.includes(kind)) &&
    (!rule.when || rule.when({ from, to, kind, features }))
  );
}

/**
 * @param {readonly ArchitectureRule[]} rules
 * @param {ImportSubject} subject
 * @param {ImportRuleMatchContext} scope
 * @param {ImportBoundaryResult} result
 * @param {boolean} firstViolation
 */
function inspectSubject(rules, subject, scope, result, firstViolation) {
  for (const rule of rules) {
    if (!matchesImportScope(rule, scope)) continue;
    const exemption =
      rule.effect === "allow" ? rule : rule.exemptions?.find((entry) => matchesImportScope(entry, scope));
    if (exemption) {
      result.importExemptions.push({
        ...subject,
        ruleId: rule.id,
        exemptionId: exemption === rule ? rule.id : rule.id + "." + exemption.id,
        reason: exemption.reason,
      });
      if (exemption === rule || exemption.stop) return;
      continue;
    }
    result.violations.push({ ...subject, ruleId: rule.id, reason: rule.reason });
    if (firstViolation) return;
  }
}

/**
 * Preserve first-match internal precedence and independent external diagnostics.
 * @param {readonly { from: string; to: string; kind: string }[]} edges
 * @param {readonly { from: string; specifier: string; kind: string }[]} external
 * @param {readonly string[]} modules
 * @param {ReadonlySet<string>} features
 * @returns {ImportBoundaryResult}
 */
export function inspectImportBoundaries(edges, external, modules, features) {
  /** @type {ImportBoundaryResult} */
  const result = { violations: [], importExemptions: [] };
  for (const edge of edges) inspectSubject(projectImportRules, edge, { ...edge, features }, result, true);
  for (const entry of external)
    inspectSubject(externalImportRules, entry, { ...entry, to: entry.specifier, features }, result, false);
  for (const from of modules)
    inspectSubject(moduleLocationRules, { from }, { from, to: "", kind: "", features }, result, false);
  return result;
}

/**
 * @param {PathSelector | ((context: ImportRuleMatchContext) => boolean) | undefined} selector
 * @returns {string | string[] | undefined}
 */
function describeSelector(selector) {
  if (Array.isArray(selector)) return selector.map((entry) => String(describeSelector(entry) ?? ""));
  return selector?.toString();
}

/**
 * @param {ArchitectureRule} rule
 * @returns {DescribedRule}
 */
function describeRule(rule) {
  return {
    ...rule,
    from: describeSelector(rule.from),
    to: describeSelector(rule.to),
    when: describeSelector(rule.when),
    pathTo: describeSelector(rule.pathTo),
    exemptions: rule.exemptions?.map((entry) => ({ ...describeRule(entry), id: rule.id + "." + entry.id })),
  };
}

export function describeArchitectureRules() {
  /** @type {[string, readonly ArchitectureRule[]][]} */
  const ruleGroups = [
    ["baseline-edge", graphRules.filter(({ baselineFamily }) => baselineFamily)],
    ["reachability", graphRules.filter(({ pathGroup }) => pathGroup)],
    ["internal-import", projectImportRules],
    ["external-import", externalImportRules],
    ["module-location", moduleLocationRules],
  ];
  /** @type {Map<ArchitectureRule, { type: string; order: number }[]>} */
  const positions = new Map(architectureRules.map((rule) => [rule, []]));
  for (const [type, rules] of ruleGroups) {
    for (const [order, rule] of rules.entries()) positions.get(rule)?.push({ type, order: order + 1 });
  }
  return architectureRules.map((rule) => ({ ...describeRule(rule), checks: positions.get(rule) ?? [] }));
}
