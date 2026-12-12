import { architectureRules, gadgetBrowser, gadgetServer, matchesEdge, matchesPath } from "./architecture-rules.mjs";

/**
 * @typedef {{ from: string; to: string; kind: string }} DependencyEdge
 * @typedef {{ ruleId: string; from: string; to: string; kind: string; reason: string }} ArchitectureDependencyViolation
 * @typedef {{ ruleId: string; path: string[]; reason: string }} ArchitecturePathViolation
 * @typedef {{ key: string; metrics: Record<string, number> }} StructureViolation
 * @typedef {{ structure: Record<string, Record<string, number>>; dependencies: string[] }} ArchitectureBaseline
 * @typedef {{
 *   structure: { violations: StructureViolation[] };
 *   architecture: { debt: string[] };
 * }} ArchitectureReviewTarget
 * @typedef {{ key: string; metric?: string; before?: number; after?: number; reason: string }} ArchitectureIssue
 */

const baselineRules = architectureRules.filter(({ baselineFamily }) => baselineFamily);
const pathRules = architectureRules.filter(({ pathGroup }) => pathGroup);

/** @param {string} path */
function domain(path) {
  // The executable root has no feature consumers. Grouping it with the
  // neutral configuration and path helpers would report artificial cycles.
  if (path === "server/main.ts") return "server/entrypoint";
  if (path === "client/auth/auth-bootstrap.ts" || path.startsWith("client/composition/")) return "client/entrypoint";
  const [layer, owner, leaf] = path.split("/");
  if (!leaf) return layer + "/(root)";
  if (gadgetServer.test(path)) return "gadget/" + owner + "/server";
  if (gadgetBrowser.test(path)) return "gadget/" + owner + "/client";
  return layer + "/" + owner;
}

/**
 * @typedef {{
 *   debt: string[];
 *   runtimeComponents: string[][];
 *   allComponents: string[][];
 *   domainEdges: DependencyEdge[];
 *   serverClientPaths: string[][];
 *   gadgetHostPaths: string[][];
 *   httpFeaturePaths: string[][];
 *   bridgeEnginePaths: string[][];
 *   documentFeaturePaths: string[][];
 *   runtimeCrossFeaturePaths: string[][];
 *   buildThemeHostPaths: string[][];
 *   projectMemoryAdapterPaths: string[][];
 *   dependencyViolations: ArchitectureDependencyViolation[];
 *   pathViolations: ArchitecturePathViolation[];
 * }} ArchitectureInspection
 */

/**
 * @param {readonly string[]} modules
 * @param {readonly DependencyEdge[]} edges
 * @param {(nodes: readonly string[], edges: readonly DependencyEdge[]) => string[][]} cycles
 * @returns {ArchitectureInspection}
 */
export function inspectArchitecture(modules, edges, cycles) {
  const domains = [...new Set(modules.map(domain))].sort();
  /** @type {Set<string>} */
  const debt = new Set();
  /** @type {ArchitectureDependencyViolation[]} */
  const dependencyViolations = [];
  /** @type {Map<string, DependencyEdge>} */
  const domainKinds = new Map();
  /** @type {Map<string, string[]>} */
  const successors = new Map(modules.map((module) => [module, []]));
  for (const { from, to, kind } of edges) {
    for (const rule of baselineRules) {
      if (!matchesEdge(rule, from, to)) continue;
      debt.add(JSON.stringify([rule.baselineFamily, from, to, kind]));
      dependencyViolations.push({ ruleId: rule.id, from, to, kind, reason: rule.reason });
    }
    const source = domain(from),
      target = domain(to);
    if (source !== target) domainKinds.set(JSON.stringify([source, target, kind]), { from: source, to: target, kind });
    successors.get(from)?.push(to);
  }

  const domainEdges = [...domainKinds.values()];
  const runtimeComponents = cycles(
    domains,
    domainEdges.filter((edge) => edge.kind !== "type"),
  );
  const allComponents = cycles(domains, domainEdges);
  const component = new Map(allComponents.flatMap((owners, index) => owners.map((owner) => [owner, index])));
  for (const { from, to, kind } of domainEdges) {
    if (component.has(from) && component.get(from) === component.get(to))
      debt.add(JSON.stringify(["domain-cycle", from, to, kind]));
  }

  /** @type {Record<string, string[][]>} */
  const pathReports = Object.fromEntries(pathRules.map(({ pathGroup }) => [pathGroup ?? "", []]));
  /** @type {ArchitecturePathViolation[]} */
  const pathViolations = [];
  for (const rule of pathRules) {
    const paths = forbiddenPaths(
      modules.filter((path) => matchesPath(rule.from, path)),
      successors,
      (path) => matchesPath(rule.pathTo ?? rule.to, path),
    );
    const group = rule.pathGroup ?? "";
    for (const path of paths) {
      pathReports[group]?.push(path);
      pathViolations.push({ ruleId: rule.id, path, reason: rule.reason });
    }
  }
  return /** @type {ArchitectureInspection} */ ({
    debt: [...debt].sort(),
    runtimeComponents,
    allComponents,
    domainEdges,
    ...pathReports,
    dependencyViolations,
    pathViolations,
  });
}

/**
 * Follow runtime, type and lazy imports and report a shortest path across each forbidden boundary.
 * @param {readonly string[]} roots
 * @param {Map<string, string[]>} successors
 * @param {(path: string) => boolean} blocked
 * @returns {string[][]}
 */
function forbiddenPaths(roots, successors, blocked) {
  const queue = [...roots];
  /** @type {Map<string, string | null>} */
  const previous = new Map(roots.map((source) => [source, null]));
  /** @type {string[][]} */
  const paths = [];
  for (let index = 0; index < queue.length; index++) {
    const source = queue[index];
    if (source === undefined) continue;
    for (const target of successors.get(source) ?? []) {
      if (previous.has(target)) continue;
      previous.set(target, source);
      if (blocked(target)) {
        /** @type {string[]} */
        const path = [];
        for (let /** @type {string | null} */ step = target; step !== null; step = previous.get(step) ?? null)
          path.unshift(step);
        paths.push(path);
      } else queue.push(target);
    }
  }
  return paths;
}

/**
 * @param {ArchitectureReviewTarget} result
 * @returns {ArchitectureBaseline}
 */
export function currentArchitectureBaseline(result) {
  return {
    structure: Object.fromEntries(
      result.structure.violations
        .map(({ key, metrics }) => /** @type {[string, Record<string, number>]} */ ([key, metrics]))
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    dependencies: result.architecture.debt,
  };
}

/**
 * @param {ArchitectureReviewTarget} result
 * @param {ArchitectureBaseline} baseline
 * @returns {ArchitectureIssue[]}
 */
export function reviewArchitecture(result, baseline) {
  const current = currentArchitectureBaseline(result);
  /** @type {ArchitectureIssue[]} */
  const issues = [];
  for (const [key, metrics] of Object.entries(current.structure)) {
    const original = baseline.structure[key];
    if (!original) {
      issues.push({ key, reason: "New responsibility or complexity violation" });
      continue;
    }
    for (const [metric, value] of Object.entries(metrics)) {
      const baselineValue = original[metric];
      if (baselineValue === undefined || value > baselineValue)
        issues.push({ key, metric, before: baselineValue, after: value, reason: "Existing measured debt grew" });
      else if (value < baselineValue)
        issues.push({ key, metric, before: baselineValue, after: value, reason: "Record the improved measurement" });
    }
  }
  for (const key of Object.keys(baseline.structure))
    if (!Object.hasOwn(current.structure, key)) issues.push({ key, reason: "Remove the resolved structure exception" });
  const allowed = new Set(baseline.dependencies);
  for (const key of current.dependencies)
    if (!allowed.delete(key)) issues.push({ key, reason: "New prohibited import or domain cycle edge" });
  for (const key of allowed) issues.push({ key, reason: "Remove the resolved dependency exception" });
  return issues;
}

/**
 * Validate that an edited baseline cannot grant permission to add or enlarge debt.
 * @param {ArchitectureBaseline} previous
 * @param {ArchitectureBaseline} next
 * @returns {ArchitectureIssue[]}
 */
export function reviewBaselineChange(previous, next) {
  /** @type {ArchitectureIssue[]} */
  const issues = [];
  for (const [key, metrics] of Object.entries(next.structure)) {
    const original = previous.structure[key];
    if (!original) {
      issues.push({ key, reason: "A baseline cannot add structure exceptions" });
      continue;
    }
    for (const metric of new Set([...Object.keys(metrics), ...Object.keys(original)])) {
      const nextValue = metrics[metric];
      const originalValue = original[metric];
      if (!Number.isSafeInteger(nextValue) || originalValue === undefined || (nextValue ?? 0) > originalValue)
        issues.push({ key, metric, reason: "A baseline cannot widen measured structure debt" });
    }
  }
  const allowed = new Set(previous.dependencies);
  for (const key of next.dependencies)
    if (!allowed.delete(key)) issues.push({ key, reason: "A baseline cannot add or duplicate dependency exceptions" });
  return issues;
}
