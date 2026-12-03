import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import { creationProgressText } from "../../shared/creation/progress.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { sessionSkillContext } from "../../shared/session-skills.js";
import { buildComposerInput } from "../../shared/engine/composer-input.js";
import { creationActive } from "./activity.js";
import type { SessionControlView, SessionWorkspaceView } from "../contracts/session-workspace.js";
import { sessionUsageView } from "../ui/session-usage.js";
import { creationStateMessage } from "./state.js";
import type { CreationSessionState } from "./session-state.js";

/** Stable activity identities and private-answer redaction are independent of the DOM. */
export function creationRoundItems(round: CreationTaskDetail, t: Translate) {
  const turn = "creation-" + round.id;
  const requestContent = buildComposerInput(round.prompt, round.attachments || []);
  requestContent.push({
    type: "text",
    text: sessionSkillContext(
      round.skillSummaries || (round.selections || []).map((selection) => ({ selection, name: { en: selection.id } })),
      "",
    ),
  });
  const request: EngineItem = {
    id: turn + "-request",
    type: "userMessage",
    content: requestContent,
    sentAt: round.createdAt / 1000,
  };
  const entries: Array<{ at: number; item: EngineItem }> = round.progress.flatMap((entry, index) => {
    const message = entry.stage === "message" || entry.stage === "reply";
    const text = message ? entry.text : creationProgressText(entry, t, creationActive(round));
    return text
      ? [
          {
            at: entry.at,
            item: {
              id: turn + "-" + (entry.id || index),
              type: "agentMessage",
              text,
              phase: entry.stage === "reply" ? "final_answer" : entry.phase || "commentary",
              status: entry.streaming && creationActive(round) ? "inProgress" : "completed",
              receivedAt: entry.at / 1000,
            },
          },
        ]
      : [];
  });
  for (const message of round.messages || []) {
    const content = buildComposerInput(message.text, message.attachments);
    content.push({
      type: "text",
      text: sessionSkillContext(
        message.skillSummaries || message.selections.map((selection) => ({ selection, name: { en: selection.id } })),
        "",
      ),
    });
    entries.push({
      at: message.createdAt,
      item: {
        id: turn + "-update-" + message.id,
        type: "userMessage",
        content,
        steer: true,
        delivery:
          message.state === "uncertain"
            ? "unconfirmed"
            : message.state === "received"
              ? "creation-received"
              : message.state === "dispatching"
                ? "creation-delivering"
                : "sent",
        sentAt: message.createdAt / 1000,
      },
    });
  }
  for (const [index, clarification] of round.clarifications.entries()) {
    entries.push({
      at: clarification.askedAt || round.createdAt,
      item: {
        id: turn + "-question-" + index,
        type: "agentMessage",
        text: clarification.questions.map((question) => question.question).join("\n\n"),
      },
    });
    if (clarification.answeredAt)
      entries.push({
        at: clarification.answeredAt,
        item: {
          id: turn + "-answer-" + index,
          type: "userMessage",
          steer: true,
          content: [
            {
              type: "text",
              text: clarification.questions
                .map((question) =>
                  question.isSecret
                    ? t("creation.privateAnswer")
                    : (clarification.answers[question.id]?.answers || []).join("\n"),
                )
                .join("\n\n"),
            },
          ],
        },
      });
  }
  entries.sort((a, b) => a.at - b.at);
  return { turn, request, entries };
}

function executionStatus(task: CreationTaskDetail, running: boolean, t: Translate): SessionWorkspaceView["status"] {
  const state = task.question
    ? "question"
    : running
      ? "running"
      : task.state === "succeeded" || task.state === "replied"
        ? "completed"
        : "idle";
  return {
    state,
    label: t(
      task.goal?.status === "paused"
        ? "common.goalPaused"
        : task.question
          ? "creation.waiting"
          : task.failure
            ? task.failure === "targetChanged"
              ? "creation.reviewRequired"
              : "creation.failed"
            : creationStateMessage(task),
    ),
    detail: "",
    icon: { question: "messageSquare", running: "sparkles", completed: "check", idle: "info" }[state],
  };
}

/** The inspector consumes public task facts and a resolved local model selection. */
export function creationWorkspaceView({
  task,
  route,
  controls,
  project,
  t,
}: {
  task: CreationTaskDetail | undefined;
  route: CreationSessionState["route"];
  controls: SessionControlView;
  project: { id: string; name: string; code?: string } | undefined;
  t: Translate;
}): SessionWorkspaceView {
  const model = controls.models.find((entry) => entry.id === controls.model);
  const running = Boolean(task && creationActive(task));
  return {
    id: route?.key || "",
    contextKind: "creation",
    inspectorAvailable: Boolean(route?.id),
    title: (task?.creation?.prompt || task?.prompt)?.replace(/\s+/g, " ").slice(0, 90) || t("creative.create"),
    cwd: task?.workspaceDirectory || "",
    project: project
      ? { id: project.id, name: project.name, code: project.code || "" }
      : route?.scope === "personal"
        ? { id: "personal", name: t("creation.personalDestination"), code: "" }
        : null,
    status: task ? executionStatus(task, running, t) : null,
    elapsedMs: task ? Math.max(0, (running ? Date.now() : task.updatedAt) - task.createdAt) : null,
    usage: sessionUsageView(task?.usage),
    hasGoal: Boolean(task?.goal),
    goal: task?.goal ? { id: task.goal.id, status: task.goal.status } : null,
    modelLabel: model?.label || t("workbench.modelUnavailable"),
    effortLabel: model?.efforts.find((entry) => entry.id === controls.effort)?.label || "",
    permissionLabel: t("creation.documentAccess"),
  };
}
