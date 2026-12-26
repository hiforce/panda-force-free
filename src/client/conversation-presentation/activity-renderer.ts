import { createActivityOutputRenderer } from "./activity-output.js";
import { closestElement, findElement, findElements, requireElement } from "../core/dom.js";
import { getBrowserI18n, localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { mergeReasoningItem } from "../../shared/activity-text.js";
import { summarizeActivity } from "../../shared/engine/codex-activity.js";
import { codexIcon } from "../core/codex-icons.js";
import { storage } from "../core/storage.js";
import type { ActivityRenderer, IdentityPort, TimingPort, TurnFramesPort } from "../contracts/features.js";
import type { StateScope } from "../contracts/ownership.js";
import { activityIconName, completedActivity, isToolActivity, type ActivityItem } from "./activity-presentation.js";
import { createActivityRowRenderer } from "./activity-rows.js";

type ActivityOptions = StateScope<"activity"> & {
  escapeHtml(value: unknown): string;
  shortPath(value: string): string;
  ensureTurnTimeline: TurnFramesPort["ensureTurnTimeline"];
  imageCwd: IdentityPort["imageCwd"];
  syncWorkedForDivider: TimingPort["syncWorkedForDivider"];
  isRenderingTurn(): boolean;
};

/** Owns activity grouping and batched summaries independently of transport delivery. */
export function createActivityRenderer({
  state,
  escapeHtml,
  shortPath,
  ensureTurnTimeline,
  imageCwd,
  syncWorkedForDivider,
  isRenderingTurn,
  mutations,
}: ActivityOptions): ActivityRenderer {
  const i18n = getBrowserI18n(),
    t = i18n.t;
  const pendingActivitySummaries = new Set<HTMLElement>();
  i18n.subscribe(() => {
    for (const activity of findElements("[data-agent-activity-group]")) updateActivitySummary(activity);
  });
  const renderActivityRow = createActivityRowRenderer({
    thread: () => state.active?.id,
    escapeHtml,
    shortPath,
    renderActivityOutput: createActivityOutputRenderer({ escapeHtml, shortPath, imageCwd }),
  });
  const chevron = codexIcon("chevronRight", "activity-chevron");
  function activityGroupExpansionKey(activity: HTMLElement) {
    const threadId = state.active?.id,
      turnId = closestElement("[data-turn-id]", activity)?.dataset.turnId,
      anchor = activity.dataset.activityGroupAnchor;
    return threadId && turnId && anchor ? `panda-force-activity-group:${threadId}:${turnId}:${anchor}` : null;
  }
  function savedActivityGroupExpansion(activity: HTMLElement) {
    const key = activityGroupExpansionKey(activity),
      saved = key && storage.get(key);
    return saved === "open" ? true : saved === "closed" ? false : null;
  }
  function setActivityGroupOpen(activity: HTMLElement, open: boolean, persist = false) {
    const button = requireElement(".activity-summary", activity),
      items = requireElement(".activity-items", activity);
    button.setAttribute("aria-expanded", String(open));
    button.classList.toggle("open", open);
    items.classList.toggle("open", open);
    if (persist && !activity.classList.contains("single")) {
      const key = activityGroupExpansionKey(activity);
      if (key) storage.set(key, open ? "open" : "closed");
    }
  }
  const ensureActivity: ActivityRenderer["ensureActivity"] = function (turnId, root, itemId, standalone = false) {
    const turn = ensureTurnTimeline(turnId, root),
      stream = requireElement(".turn-event-stream", turn),
      existing = itemId
        ? closestElement(
            "[data-agent-activity-group]",
            findElement(`[data-item-id="${CSS.escape(String(itemId))}"]`, turn),
          )
        : null;
    if (existing) return existing;
    let activity = standalone ? null : state.activities.get(turnId);
    if (
      !activity?.isConnected ||
      activity.parentElement !== stream ||
      stream.lastElementChild !== activity ||
      activity.dataset.standalone === "true"
    ) {
      activity = document.createElement("div");
      activity.className = "activity-group active";
      activity.dataset.agentActivityGroup = "";
      activity.dataset.activityGroupAnchor = String(itemId || "activity");
      if (standalone) activity.dataset.standalone = "true";
      setMessageHtml(
        activity,
        `<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer"><span data-pf-message="common.working">Working</span></span>${chevron}</button><div class="activity-items open"></div>`,
      );
      const group = activity;
      const toggle = requireElement(".activity-summary", group);
      toggle.onclick = () => setActivityGroupOpen(group, !toggle.classList.contains("open"), true);
      stream.append(activity);
      mutations.collection("activities").set(turnId, activity);
    }
    if (!state.activityItems.has(turnId)) mutations.collection("activityItems").set(turnId, new Map());
    return activity;
  };
  function activityItemId(item: ActivityItem) {
    const requestId = "requestId" in item ? item.requestId : undefined;
    return String(item.id || item.callId || requestId || `${item.type}-${Date.now()}`);
  }
  function setActivitySummaryIcon(activity: HTMLElement, item: ActivityItem | undefined) {
    const holder = findElement(".activity-summary-icon", activity),
      icon = item && activityIconName(item);
    if (holder) {
      holder.hidden = !icon;
      setMessageHtml(holder, icon ? codexIcon(icon) : "");
    }
  }
  function updateActivitySummary(activity: HTMLElement | null) {
    if (!activity) return;
    if (isRenderingTurn()) {
      pendingActivitySummaries.add(activity);
      return;
    }
    const turn = closestElement("[data-turn-id]", activity),
      turnId = turn?.dataset.turnId,
      allItems = turnId ? state.activityItems.get(turnId) : undefined,
      rows = [...findElements(".activity-item", activity)].filter((row) => !row.hidden),
      items = rows.flatMap((row) => {
        const id = row.dataset.itemId;
        const item = id ? allItems?.get(id) : undefined;
        return item ? [item] : [];
      }),
      summary = findElement(".activity-summary-copy", activity);
    if (!turnId || !summary) return;
    activity.hidden = items.length === 0;
    activity.classList.toggle("single", items.length === 1);
    const toolsOnly = items.every(isToolActivity);
    activity.classList.toggle("tool-group", toolsOnly);
    const activeItem =
        items.findLast?.((item) => summarizeActivity(item).active) ||
        [...items].reverse().find((item) => summarizeActivity(item).active),
      savedOpen = savedActivityGroupExpansion(activity);
    if (activeItem) {
      const data = summarizeActivity(activeItem);
      setActivitySummaryIcon(activity, activeItem);
      localizeText(summary, data.labelKey);
      summary.classList.add("loading-shimmer");
      activity.classList.add("active");
      setActivityGroupOpen(activity, items.length === 1 || (savedOpen ?? !toolsOnly));
    } else {
      const { primary, label } = completedActivity(items, t, (parts) => i18n.format.list(parts));
      setActivitySummaryIcon(activity, primary);
      setOpaqueText(summary, label);
      summary.classList.remove("loading-shimmer");
      activity.classList.remove("active");
      setActivityGroupOpen(activity, items.length === 1 || (savedOpen ?? false));
    }
    syncWorkedForDivider(turnId);
  }
  function addActivity(item: ActivityItem, activity: HTMLElement, id = activityItemId(item)) {
    const turnId = closestElement("[data-turn-id]", activity)?.dataset.turnId;
    if (!turnId) return;
    const items = new Map(state.activityItems.get(turnId) || []),
      box = requireElement(".activity-items", activity);
    item = mergeReasoningItem(items.get(id), item);
    items.set(id, item);
    mutations.collection("activityItems").set(turnId, items);
    renderActivityRow(box, id, item);
    updateActivitySummary(activity);
  }
  return {
    ensureActivity,
    activityItemId,
    updateActivitySummary,
    addActivity,
    flush() {
      for (const activity of pendingActivitySummaries) updateActivitySummary(activity);
      pendingActivitySummaries.clear();
    },
  };
}
