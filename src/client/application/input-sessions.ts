import { harnessId } from "../../shared/engine/session-reference.js";

import type { InputSessionsPort } from "../contracts/composer-ports.js";
import type { FeatureOptions } from "./ports.js";

type InputSessionOptions = FeatureOptions<
  "selection" | "viewUpdates" | "sessions" | "state",
  "transport" | "navigation" | "workspace" | "projects" | "delivery",
  "inputSessions"
>;

// Prepares one native input destination and preserves a committed session across metadata failures.
export function assembleInputSessions({
  transportPort,
  selection,
  viewUpdates,
  sessions,
  state,
  navigationPort,
  workspacePort,
  projectsPort,
  deliveryPort,
}: InputSessionOptions): InputSessionsPort {
  const resumeActiveThread: InputSessionsPort["resumeActiveThread"] = async (thread = state.active) => {
    if (!thread) return null;
    const generation = selection.current;
    const resumed = await transportPort.rpc("thread/resume", {
      threadId: thread.id,
      excludeTurns: true,
      pandaPrepareInput: true,
    });
    if (generation === selection.current && state.active?.id === thread.id) {
      sessions.replaceActive({ ...state.active, ...resumed.thread });
      viewUpdates.request("header");
    }
    return resumed;
  };
  // Both immediate and queued input use the same creation/association boundary.
  const prepareInputSession: InputSessionsPort["prepareInputSession"] = async ({
    thread,
    cwd,
    model,
    policy,
    projectId,
    generation,
    pending,
    token,
    resumeExisting = true,
    onCreated,
  }) => {
    if (!thread) {
      const projectless = projectId ? false : state.projectless;
      const workspace = await workspacePort.prepareBusinessSession(projectId);
      const result = await transportPort.rpc("thread/start", {
        cwd: workspace?.path || cwd,
        model,
        ...policy,
        ...(projectId ? { pandaProjectId: projectId } : {}),
        sessionStartSource: "startup",
        pandaProjectless: projectless,
      });
      const created = { ...result.thread, projectless };
      thread = created;
      onCreated?.(created);
      if (projectId) {
        const binding = result.pandaProjectBinding;
        if (
          (result.pandaProjectId === projectId && result.pandaProjectCatalog) ||
          (result.pandaHarness === true &&
            harnessId(thread.id) &&
            binding &&
            binding.projectId === projectId &&
            binding.threadId === thread.id)
        ) {
          // A receipt confirms the write; only an authenticated catalog response updates visibility.
          projectsPort.businessProjects.confirmAssignment(thread.id);
        } else projectsPort.businessProjects.pendingAssignments.set(thread.id, projectId);
      }
      pending.owner = thread.id;
      deliveryPort.lockIfFree(thread.id, token);
      sessions.addSummary(thread);
      if (generation === selection.current) {
        sessions.replaceActive(thread);
        navigationPort.rememberActiveThread(thread.id);
        viewUpdates.request("sessionOpened", thread.id);
        viewUpdates.request("contextUsage");
        viewUpdates.request("header");
        viewUpdates.request("approvals");
      }
      viewUpdates.request("sidebar");
    } else if (resumeExisting && thread.canAcceptDirectInput !== true) await resumeActiveThread(thread);
    await projectsPort.businessProjects.finishAssignment(thread);
    return { ...thread, turns: thread.turns || [] };
  };
  return {
    prepareInputSession,
    resumeActiveThread,
  };
}
