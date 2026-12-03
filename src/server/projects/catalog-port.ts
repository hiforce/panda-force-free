import type { ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import type { ProjectSessionBinding } from "../conversation-history/session-membership.js";

export interface ProjectRepository {
  snapshot(): ProjectSnapshot | Promise<ProjectSnapshot>;
  project(id: string): unknown;
  save(input: unknown, revision: unknown): ProjectSnapshot | Promise<ProjectSnapshot>;
  bindSession(projectId: string, session: ProjectSessionBinding): ProjectSnapshot | Promise<ProjectSnapshot>;
  assign(
    projectId: string | null,
    sessions: readonly ProjectSessionBinding[],
    revision: unknown,
  ): ProjectSnapshot | Promise<ProjectSnapshot>;
  refreshSessions(sessions: readonly SessionSummary[]): ProjectSnapshot | null | Promise<ProjectSnapshot | null>;
  forgetSession(id: string): ProjectSnapshot | null | Promise<ProjectSnapshot | null>;
}
