import type { CreationOutputType, CreationRequest, CreationTaskDetail } from "../../shared/creation/contracts.js";
import { CreationConversationHistory } from "./activity-conversation.js";
import type { creationSessionRoute } from "../navigation/creation-session-route.js";

/** One page-owned model is shared by read and command controllers; views own only DOM state. */
export class CreationSessionState {
  route: ReturnType<typeof creationSessionRoute> = null;
  task?: CreationTaskDetail;
  epoch = 0;
  timer?: ReturnType<typeof setTimeout>;
  reading = false;
  goalWriting = false;
  goalRevision = 0;
  pendingGoal?: import("../../shared/creation/contracts.js").CreationGoalCommand;
  readonly sending = new Set<string>();
  readonly stopping = new Map<string, Promise<void>>();
  updateTarget?: { id: string; generation: number };
  pending?: { id: string; taskId?: string; request: CreationRequest | Record<string, unknown> };
  output?: CreationOutputType;
  media?: import("../../shared/creation/media-executors.js").CreationMediaChoice | null;
  readonly conversation = new CreationConversationHistory();
  historyController = new AbortController();
  historyLoading = false;
  historyCheckedAt = 0;
  historyFailed = false;
  readonly previous = new Map<string, { task: CreationTaskDetail; at: number }>();

  freshDraftKey() {
    const route = this.route;
    if (!route || route.id || this.pending || this.sending.has(route.key)) return;
    return route.key;
  }

  discardConversationHistory() {
    this.historyController.abort();
    this.historyController = new AbortController();
    this.conversation.reset();
    this.historyCheckedAt = 0;
  }
}
