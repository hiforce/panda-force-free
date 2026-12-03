import { createActiveConversationSync } from "../application/active-conversation-sync.js";
import { createSessionSummarySync } from "../application/session-summary-sync.js";
import { assembleSynchronization } from "../application/synchronization.js";
import type { ApplicationPorts } from "../application/ports.js";

type SynchronizationPeers = Pick<
  ApplicationPorts,
  | "goals"
  | "transport"
  | "status"
  | "repositories"
  | "models"
  | "queue"
  | "history"
  | "timing"
  | "timeline"
  | "composer"
  | "viewport"
>;

export function composeSessionSynchronization(
  environment: ApplicationPorts["environment"],
  peers: SynchronizationPeers,
) {
  const { sessions, viewUpdates, workspacePreparation, $ } = environment;
  const shared = {
    sessions,
    viewUpdates,
    state: environment.stateFor("synchronization").state,
    transportPort: peers.transport,
    statusPort: peers.status,
    repositoriesPort: peers.repositories,
  };
  const active = createActiveConversationSync({
    ...shared,
    $,
    historyPort: peers.history,
    timingPort: peers.timing,
    timelinePort: peers.timeline,
    composerPort: peers.composer,
    viewportPort: peers.viewport,
  });
  const summary = createSessionSummarySync({
    ...shared,
    workspacePreparation,
    modelsPort: peers.models,
    applyActiveSummary: active.applySummary,
  });
  return assembleSynchronization({
    active,
    summary,
    loadGoal: (id) => peers.goals.loadGoal(id),
    refreshQueue: () => peers.queue.refreshMessageQueue(),
    viewUpdates,
  });
}
