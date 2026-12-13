export const workbenchRoutePages = [
  "workspace",
  "bots",
  "tasks",
  "projects",
  "project",
  "deliverables",
  "connections",
  "documents",
  "create",
  "creation",
  "skills",
  "publish",
  "tools",
  "new",
  "task",
] as const;
type Page = (typeof workbenchRoutePages)[number];

export interface WorkbenchRoute {
  page: Page | "memory-source" | "settings";
  id: string;
  cwd?: string;
  projectId: string;
  documentId: string;
}

export type WorkbenchView =
  WorkbenchRoute["page"] | "project-sessions" | "project-content" | "project-code" | "project-memory" | "activity";
