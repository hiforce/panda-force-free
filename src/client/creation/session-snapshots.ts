import type { ActivityTask } from "./activity-model.js";
import { isRecord } from "../../shared/records.js";
import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { creationSessionRoute } from "../navigation/creation-session-route.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import type { CreationConversationHistory } from "./activity-conversation.js";

type Route = ReturnType<typeof creationSessionRoute>;
type HistorySnapshot = ReturnType<CreationConversationHistory["snapshot"]>;

interface SessionSnapshot {
  at: number;
  task: CreationTaskDetail;
  rounds: CreationTaskDetail[];
  conversation: HistorySnapshot;
  routeId?: string;
}

interface ActivitySnapshot {
  at: number;
  tasks: ActivityTask[];
  before: number;
}

const conversationKey = (identity: string, route: Route) =>
  STORAGE_KEYS.creationSnapshotFor(identity, "conversation:" + (route?.key || ""));
const snapshotLifetime = 300000;

function redactAnswers(round: CreationTaskDetail): CreationTaskDetail {
  return {
    ...round,
    clarifications: round.clarifications.map((entry) => ({
      ...entry,
      answers: Object.fromEntries(
        entry.questions
          .filter((question) => !question.isSecret)
          .map((question) => [question.id, entry.answers[question.id]]),
      ),
    })),
  };
}

export function storeCreationSessionSnapshot(
  identity: string,
  route: Route,
  task: CreationTaskDetail,
  rounds: CreationTaskDetail[],
  conversation: HistorySnapshot,
) {
  const snapshot: SessionSnapshot = {
    at: Date.now(),
    task: redactAnswers(task),
    rounds: rounds.map(redactAnswers),
    conversation,
    routeId: route?.id,
  };
  if (JSON.stringify(snapshot).length > 512000) return;
  const key = conversationKey(identity, route),
    indexKey = STORAGE_KEYS.creationSnapshotFor(identity, "conversation-index");
  const prior: unknown = storage.getSessionJson(indexKey, []);
  const index = (Array.isArray(prior) ? prior : []).filter((value) => typeof value === "string" && value !== key);
  index.push(key);
  for (const key of index.slice(0, -5)) storage.removeSession(key);
  storage.setSessionJson(indexKey, index.slice(-5));
  storage.setSessionJson(key, snapshot);
}

export function readCreationActivityCache(identity: string): ActivitySnapshot | null {
  const cached = storage.getSessionJson(STORAGE_KEYS.creationSnapshotFor(identity, "list"), null);
  if (!isRecord(cached)) return null;
  const tasks = Array.isArray(cached.tasks)
    ? cached.tasks.filter(
        (row): row is ActivityTask =>
          isRecord(row) &&
          (row.scope === "personal" || row.scope === "application") &&
          isRecord(row.task) &&
          typeof row.task.id === "string",
      )
    : [];
  return {
    at: typeof cached.at === "number" ? cached.at : 0,
    before: typeof cached.before === "number" && Number.isSafeInteger(cached.before) ? cached.before : 0,
    tasks,
  };
}

export function readCreationSessionSnapshot(
  identity: string,
  route: Route,
):
  | { kind: "conversation"; task: CreationTaskDetail; rounds: CreationTaskDetail[]; conversation: HistorySnapshot }
  | { kind: "activity"; task: CreationTaskDetail; rounds: CreationTaskDetail[] }
  | undefined {
  const cached = storage.getSessionJson(conversationKey(identity, route), null);
  const saved =
    isRecord(cached) && isRecord(cached.task) && isRecord(cached.conversation)
      ? (cached as unknown as SessionSnapshot)
      : null;
  if (
    saved &&
    Date.now() - saved.at < snapshotLifetime &&
    (saved.routeId === route?.id || saved.task?.id === route?.id) &&
    Array.isArray(saved.rounds)
  )
    return { kind: "conversation", task: saved.task, rounds: saved.rounds, conversation: saved.conversation };
  const list = readCreationActivityCache(identity);
  if (!list || !(Date.now() - list.at < snapshotLifetime)) return;
  const found = list.tasks.find((row) => row.task?.id === route?.id && row.scope === route?.scope);
  if (found) {
    const task = { ...found.task, progress: [], clarifications: [] };
    return { kind: "activity", task, rounds: [task] };
  }
}

export function removeCreationSessionSnapshot(identity: string, route: Route) {
  storage.removeSession(conversationKey(identity, route));
}

export function removeCreationActivitySnapshot(identity: string) {
  storage.removeSession(STORAGE_KEYS.creationSnapshotFor(identity, "list"));
}
