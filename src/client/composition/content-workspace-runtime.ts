import { createRepositoryView } from "../projects/repository-view.js";
import { createProjectMemoryView } from "../projects/memory-view.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { createCreativeWorkspace } from "../creative/workspace.js";
import type { ContentProject } from "../contracts/content-project.js";
import { createSkillsWorkspace } from "../creative/skills.js";
import { createPublishWorkspace } from "../creative/publish.js";
import type { createLazyTemplateManager } from "../templates/lazy-settings.js";
import type { ProjectReadAhead } from "../creative/read-ahead.js";
import type { ComposerMount } from "../contracts/workbench.js";

/** Optional content routes share code, while each mounted workspace owns its requests and dialogs. */
export function createContentWorkspace(
  kind: "create" | "project" | "code" | "memory" | "skills" | "publish",
  t: Translate,
  identity: string,
  projects: () => ContentProject[],
  navigate: (path: string) => void,
  manager?: ReturnType<typeof createLazyTemplateManager>,
  readAhead?: ProjectReadAhead,
  composer?: ComposerMount,
) {
  if (kind === "code") return createRepositoryView(t, projects);
  if (kind === "memory") return createProjectMemoryView(t, projects);
  if (kind === "skills") return createSkillsWorkspace(t, navigate, manager!);
  if (kind === "publish") return createPublishWorkspace(t, projects, navigate, manager!);
  if (!composer) throw new Error("A registered composer provider is required");
  return createCreativeWorkspace(
    t,
    identity,
    projects,
    navigate,
    composer,
    kind === "project" ? "project" : "personal",
    readAhead,
  );
}
