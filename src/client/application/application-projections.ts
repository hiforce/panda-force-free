import type { ApplicationPorts } from "./ports.js";
import type { RenderBatch } from "../contracts/platform.js";
import type { ProjectionHandlers } from "../contracts/repositories.js";

type Port<Name extends keyof ApplicationPorts, Capabilities extends keyof ApplicationPorts[Name]> = Pick<
  ApplicationPorts[Name],
  Capabilities
>;

interface Options {
  attach: (handlers: ProjectionHandlers) => void;
  renderBatch: Pick<RenderBatch, "subscribe">;
  transport: Port<"transport", "attach" | "syncHarnessRoute">;
  connection: Port<"connection", "handle" | "setStatus" | "onDisrupted">;
  navigation: {
    workbench: {
      workbench: Pick<ApplicationPorts["workbench"]["workbench"], "refresh" | "threadOpened" | "taskStarted">;
    };
    sidebar: Port<"sidebar", "renderThreads">;
    workspace: Port<
      "workspace",
      "renderHeader" | "refreshComposerPlaceholder" | "applySelectedProjectWorkspace" | "syncProjectControl"
    >;
  };
  session: {
    workspace: Port<"sessionWorkspace", "refresh">;
    details: Port<"details", "syncSummaryPanel">;
    review: Port<"review", "renderChanges"> & {
      reviewController: Pick<ApplicationPorts["review"]["reviewController"], "flush">;
    };
    goals: Port<"goals", "syncGoalStatusSurface">;
    status: Port<"status", "syncSessionStatusSurface">;
    models: Port<"models", "renderContextUsage">;
  };
  stream: {
    activity: { activityRenderer: Pick<ApplicationPorts["activity"]["activityRenderer"], "flush"> };
    composer: Port<"composer", "syncComposerSubmitState" | "resizePrompt" | "persistComposerDraft">;
    timeline: Port<"timeline", "renderThread">;
    sideTasks: Port<"sideTasks", "renderSideTasks" | "flush">;
    delivery: Port<"delivery", "renderPendingUserMessages">;
    approvals: Port<"approvals", "restorePendingApprovals"> & {
      approvalMenuController: Pick<ApplicationPorts["approvals"]["approvalMenuController"], "close">;
    };
    messages: Port<"messages", "upsertItem">;
  };
}

/** The application binds transport and batching before projection requests made during startup are replayed. */
export function assembleApplicationProjections({
  attach,
  renderBatch,
  transport,
  connection,
  navigation,
  session,
  stream,
}: Options): ApplicationPorts["applicationProjections"] {
  function bind() {
    transport.attach({
      envelope: connection.handle,
      status: connection.setStatus,
      disrupted: connection.onDisrupted,
    });
    renderBatch.subscribe((turnId) => {
      stream.activity.activityRenderer.flush();
      session.review.reviewController.flush(turnId);
      stream.sideTasks.flush();
    });
    attach({
      sessionWorkspace: () => {
        transport.syncHarnessRoute();
        session.workspace.refresh();
      },
      workbench: () => navigation.workbench.workbench?.refresh(),
      sidebar: () => navigation.sidebar.renderThreads(),
      header: () => {
        navigation.workspace.renderHeader();
        session.workspace.refresh();
      },
      details: () => session.details.syncSummaryPanel(),
      review: () => {
        session.review.renderChanges();
        session.workspace.refresh();
      },
      goals: (id) => {
        session.goals.syncGoalStatusSurface(id);
        session.workspace.refresh();
      },
      status: () => {
        session.status.syncSessionStatusSurface();
        session.workspace.refresh();
      },
      contextUsage: () => {
        session.models.renderContextUsage();
        session.workspace.refresh();
      },
      composerSubmit: () => stream.composer.syncComposerSubmitState(),
      composerLayout: () => stream.composer.resizePrompt(),
      composerDraft: () => stream.composer.persistComposerDraft(),
      conversation: ({ thread, loadMore }) => stream.timeline.renderThread(thread, loadMore),
      sideTasks: () => stream.sideTasks.renderSideTasks(),
      pendingMessages: () => stream.delivery.renderPendingUserMessages(),
      approvals: () => stream.approvals.restorePendingApprovals(),
      approvalMenu: () => stream.approvals.approvalMenuController.close(),
      sessionOpened: (id) => navigation.workbench.workbench?.threadOpened(id),
      newTask: () => navigation.workbench.workbench?.taskStarted(),
      composerPlaceholder: () => navigation.workspace.refreshComposerPlaceholder(),
      workspaceContext: () => {
        navigation.workspace.applySelectedProjectWorkspace();
        navigation.workspace.syncProjectControl();
      },
      item: ({ item, turnId, root, live }) => stream.messages.upsertItem(item, turnId, root, live),
    });
  }
  return { bind };
}
