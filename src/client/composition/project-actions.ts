import type { Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import type { ProjectActions } from "../contracts/workbench.js";
import { createProjectDialogs } from "../projects/dialogs.js";

export function createProjectActions(
  catalog: BusinessProjects,
  t: Translate,
  navigate: (path: string) => void,
  changed: () => void,
): ProjectActions {
  const projectPath = (id: string) => "/project?id=" + encodeURIComponent(id);
  const dialogs = createProjectDialogs({
    catalog,
    t,
    onSaved: (project: { id: string }) => navigate(projectPath(project.id)),
    onAssigned: changed,
  });
  return {
    edit: dialogs.edit,
    associate: dialogs.associate,
    async associateSession(id) {
      const { projectReadMessage } = catalog.sessionProject(id);
      if (projectReadMessage) {
        if (projectReadMessage === "errors.couldNotLoadProjects") catalog.confirmAssignment(id);
        return;
      }
      if (!catalog.ready) await catalog.load();
      const assignment = catalog.assignment(id);
      if (assignment) {
        navigate(projectPath(assignment.projectId) + "&tab=sessions");
        return;
      }
      await dialogs.associate(null, [id]);
    },
  };
}
