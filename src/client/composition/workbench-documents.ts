import type { Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { createSiteBuildWorkspace } from "../builds/controller.js";
import { createDeliveryWorkspace } from "../delivery/controller.js";
import { createProjectDocumentWorkspace } from "../documents/authoring/controller.js";
import { createDocumentWorkspace } from "../documents/controller.js";
import { createDocumentPublicationWorkspace } from "../documents/publication/controller.js";
import { createEditorialWorkspace } from "../editorial/controller.js";
import { createPackageManager } from "../plugins/controller.js";
import { createPublishingWorkspace } from "../publishing/controller.js";
import { createSocialWorkspace } from "../social/controller.js";
import { createDocumentAuthoringIntegrations } from "./document-authoring.js";

interface WorkbenchDocumentOptions {
  t: Translate;
  identityKey: string;
  catalog: Pick<BusinessProjects, "get" | "projects">;
  onDocumentFocusChanged(active: boolean): void;
}

export function createWorkbenchDocuments({
  t,
  identityKey,
  catalog,
  onDocumentFocusChanged,
}: WorkbenchDocumentOptions) {
  const delivery = createDeliveryWorkspace(t);
  const building = createSiteBuildWorkspace(t, delivery);
  const publishing = createPublishingWorkspace(t, createSocialWorkspace(t));
  const editorial = createEditorialWorkspace(t);
  const sources = createDocumentWorkspace({
    t,
    identityKey,
    publishing,
    building,
    delivery,
    packages: createPackageManager(t),
  });
  return createProjectDocumentWorkspace({
    t,
    identityKey,
    projects: () => catalog.projects(),
    integrations: createDocumentAuthoringIntegrations(t, identityKey, (id) => catalog.get(id) ?? undefined),
    onDocumentFocusChanged,
    sources,
    publishing: createDocumentPublicationWorkspace(t, {
      building,
      channels: publishing,
      editorial,
      identityKey,
      destinations: {
        open: (space, scope) =>
          delivery.open(space, undefined, scope?.storage === "files" ? scope.projectId : undefined),
        close: delivery.close,
      },
    }),
  });
}
