import { createWorkbench } from "../workbench/controller.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";

import type { WorkbenchOptions } from "../contracts/workbench.js";

type WorkbenchAssembly = Pick<
  WorkbenchOptions,
  "state" | "t" | "i18n" | "catalog" | "routes" | "actions" | "sessions" | "projects" | "features"
> & {
  identity: WorkbenchOptions["identityKey"];
  workspacePreparation: WorkbenchOptions["preparation"];
  onViewChange: WorkbenchOptions["signals"]["onViewChange"];
};

export function assembleWorkbench({
  identity,
  state,
  t,
  i18n,
  workspacePreparation,
  catalog,
  routes,
  actions,
  sessions,
  projects,
  features,
  onViewChange,
}: WorkbenchAssembly) {
  const workbench = createWorkbench({
    state,
    t,
    i18n,
    preparation: workspacePreparation,
    identityKey: identity,
    catalog,
    routes,
    actions,
    sessions,
    projects,
    features,
    signals: {
      onViewChange,
      restricted: () => globalThis.__pandaForceIdentity?.role === "member",
      creationRoute: creationSessionRoute,
    },
  });
  return { workbench };
}
