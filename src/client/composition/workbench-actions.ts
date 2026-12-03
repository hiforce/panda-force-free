import type { PanelsPort, SidebarLayoutPort, WorkspacePort } from "../contracts/features.js";
import type { WorkbenchShellActions } from "../contracts/workbench.js";

export function workbenchShellActions(
  sidebar: Pick<SidebarLayoutPort, "mobileSidebarEnabled" | "setSidebarOpen">,
  panels: Pick<PanelsPort, "openFilesDialog">,
  workspace: Pick<WorkspacePort, "openFolderPicker">,
): WorkbenchShellActions {
  return {
    chooseFolder: () => workspace.openFolderPicker(),
    openFiles: () => panels.openFilesDialog(),
    closeSidebar() {
      if (sidebar.mobileSidebarEnabled()) sidebar.setSidebarOpen(false);
    },
  };
}
