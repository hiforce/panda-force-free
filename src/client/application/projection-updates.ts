import type {
  ProjectionArguments,
  ProjectionHandlers,
  ProjectionPayloads,
  ProjectionUpdates,
} from "../contracts/repositories.js";

type Target = keyof ProjectionPayloads;

const replay = {
  composerPlaceholder: true,
  workspaceContext: true,
  item: true,
  workbench: true,
  sidebar: true,
  header: true,
  details: true,
  review: true,
  goals: true,
  status: true,
  contextUsage: true,
  composerSubmit: true,
  composerLayout: true,
  composerDraft: true,
  conversation: true,
  sideTasks: true,
  pendingMessages: true,
  approvals: true,
  approvalMenu: true,
  sessionOpened: false,
  newTask: false,
  sessionWorkspace: true,
} as const satisfies Record<Target, boolean>;

const targets = new Set(Object.keys(replay) as Target[]);

/** Features can request updates. Only application assembly installs handlers and replays startup invalidations. */
export function createProjectionUpdates() {
  let handlers: Readonly<ProjectionHandlers> | null = null;
  const active = new Set<Target>();
  const pending = new Map<Target, () => void>();

  function request<K extends Target>(target: K, ...args: ProjectionArguments<K>) {
    if (!targets.has(target)) throw new Error(`Unknown projection: ${target}`);
    if (!handlers) {
      if (replay[target]) pending.set(target, () => request(target, ...args));
      return;
    }
    if (active.has(target)) return;
    active.add(target);
    try {
      // The public rest tuple requires a payload for all targets whose contract excludes undefined.
      handlers[target](args[0] as ProjectionPayloads[K]);
    } finally {
      active.delete(target);
    }
  }

  function attach(next: ProjectionHandlers) {
    if (handlers) throw new Error("Projection handlers already attached");
    for (const target of targets)
      if (typeof next[target] !== "function") throw new Error(`Missing projection: ${target}`);
    handlers = Object.freeze(
      Object.fromEntries([...targets].map((target) => [target, next[target]])) as ProjectionHandlers,
    );
    for (const update of pending.values()) update();
    pending.clear();
  }

  const requests: ProjectionUpdates = Object.freeze({ request });
  return Object.freeze({ requests, attach });
}
