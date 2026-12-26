import type { ComposerCapability, CreationActivityCapability } from "../../sdk/client/capabilities.js";
import type { GadgetRow } from "../ports.js";
import type { DataView } from "../../../shared/data-view.js";
import type { SessionSummary } from "../../../shared/engine/types.js";
import type { ProductProject } from "../../../shared/data-contracts.js";
/** Route admission is an application policy, separate from the generic layout host. */
export function gadgetApplicationNavigation(navigate: (path: string) => void) {
  return (path: string) => {
    if (
      /^\/(?:task\/|tasks(?:\?|$)|project(?:\?|s(?:\?|$))|skills(?:\?|\/|$)|bots(?:\?|$)|create(?:\?|$)|publish(?:\?|$)|documents(?:\?|$))/.test(
        path,
      ) &&
      !/[\\\r\n\0]/.test(path)
    )
      navigate(path);
  };
}
export interface ProjectionCapability {
  ready(): boolean;
  load(): Promise<void>;
  rows(): GadgetRow[];
  open?(id: string): boolean;
}
/** Select the capabilities available to compiled system components at the common host. */
export function systemGadgetCapabilities(options: {
  composer: ComposerCapability;
  creations: CreationActivityCapability;
  openSession(id: string): void;
  ready(): boolean;
  loadProjects(): Promise<void>;
  recent: { ready(): boolean; load(): Promise<void> };
  sessions(): DataView<SessionSummary>[];
  projects(): ProductProject[];
  projectForSession(id: string): DataView<ProductProject> | null;
  status(session: DataView<SessionSummary>): string;
}) {
  const projects = () => options.projects().map((p) => ({ id: p.id, title: p.name, description: p.code }));
  const sessions: ProjectionCapability = {
    ready: () => options.ready() && options.recent.ready(),
    async load() {
      await Promise.all([options.loadProjects(), options.recent.load()]);
    },
    open(id) {
      if (!id || id.length > 200) return false;
      options.openSession(id);
      return true;
    },
    rows: () =>
      options.sessions().map((s) => ({
        id: s.id,
        title: s.name || s.preview || "",
        description: options.projectForSession(s.id)?.name || "",
        status:
          (
            {
              "common.inProgress": "running",
              "workbench.needsReview": "review",
              "sessions.completed": "done",
              "common.failed": "error",
            } as Record<string, string>
          )[options.status(s)] || "ready",
      })),
  };
  return new Map<string, unknown>([
    ["panda.composer", options.composer],
    ["panda.sessions", sessions],
    [
      "panda.projects",
      { ready: options.ready, load: options.loadProjects, rows: projects } satisfies ProjectionCapability,
    ],
    ["panda.creations", options.creations],
  ]);
}
