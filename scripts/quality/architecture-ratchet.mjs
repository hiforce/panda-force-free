import { architectureRules, gadgetBrowser, gadgetServer, matchesEdge, matchesPath } from "./architecture-rules.mjs";

const baselineRules = architectureRules.filter(({ baselineFamily }) => baselineFamily);
const pathRules = architectureRules.filter(({ pathGroup }) => pathGroup);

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

export function inspectArchitecture(modules, edges, cycles) {
  const domains = [...new Set(modules.map(domain))].sort();
  const debt = new Set();
  const dependencyViolations = [];
  const domainKinds = new Map();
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
    successors.get(from).push(to);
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

  const pathReports = Object.fromEntries(pathRules.map(({ pathGroup }) => [pathGroup, []]));
  const pathViolations = [];
  for (const rule of pathRules) {
    const paths = forbiddenPaths(
      modules.filter((path) => matchesPath(rule.from, path)),
      successors,
      (path) => matchesPath(rule.pathTo ?? rule.to, path),
    );
    for (const path of paths) {
      pathReports[rule.pathGroup].push(path);
      pathViolations.push({ ruleId: rule.id, path, reason: rule.reason });
    }
  }
  return {
    debt: [...debt].sort(),
    runtimeComponents,
    allComponents,
    domainEdges,
    ...pathReports,
    dependencyViolations,
    pathViolations,
  };
}

/** Follow runtime, type and lazy imports and report a shortest path across each forbidden boundary. */
function forbiddenPaths(roots, successors, blocked) {
  const queue = [...roots];
  const previous = new Map(roots.map((source) => [source, null]));
  const paths = [];
  for (let index = 0; index < queue.length; index++) {
    const source = queue[index];
    for (const target of successors.get(source)) {
      if (previous.has(target)) continue;
      previous.set(target, source);
      if (blocked(target)) {
        const path = [];
        for (let step = target; step !== null; step = previous.get(step)) path.unshift(step);
        paths.push(path);
      } else queue.push(target);
    }
  }
  return paths;
}

export function currentArchitectureBaseline(result) {
  return {
    structure: Object.fromEntries(
      result.structure.violations.map(({ key, metrics }) => [key, metrics]).sort(([a], [b]) => a.localeCompare(b)),
    ),
    dependencies: result.architecture.debt,
  };
}

export function reviewArchitecture(result, baseline) {
  const current = currentArchitectureBaseline(result);
  const issues = [];
  for (const [key, metrics] of Object.entries(current.structure)) {
    const original = baseline.structure[key];
    if (!original) {
      issues.push({ key, reason: "New responsibility or complexity violation" });
      continue;
    }
    for (const [metric, value] of Object.entries(metrics)) {
      if (!(metric in original) || value > original[metric])
        issues.push({ key, metric, before: original[metric], after: value, reason: "Existing measured debt grew" });
      else if (value < original[metric])
        issues.push({ key, metric, before: original[metric], after: value, reason: "Record the improved measurement" });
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

/** Validate that an edited baseline cannot grant permission to add or enlarge debt. */
export function reviewBaselineChange(previous, next) {
  const issues = [];
  for (const [key, metrics] of Object.entries(next.structure)) {
    const original = previous.structure[key];
    if (!original) {
      issues.push({ key, reason: "A baseline cannot add structure exceptions" });
      continue;
    }
    for (const metric of new Set([...Object.keys(metrics), ...Object.keys(original)]))
      if (
        !Number.isSafeInteger(metrics[metric]) ||
        !Object.hasOwn(original, metric) ||
        metrics[metric] > original[metric]
      )
        issues.push({ key, metric, reason: "A baseline cannot widen measured structure debt" });
  }
  const allowed = new Set(previous.dependencies);
  for (const key of next.dependencies)
    if (!allowed.delete(key)) issues.push({ key, reason: "A baseline cannot add or duplicate dependency exceptions" });
  return issues;
}
