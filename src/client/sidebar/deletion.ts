import { errorMessage } from "../../shared/errors.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import { findElement, requireElement } from "../core/dom.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import type { SidebarOptions, SidebarSession } from "./contracts.js";
import { workbenchSessionOptions } from "./menus.js";

export function createSidebarDeletion(
  {
    state,
    sessions,
    t,
    catalog,
    display,
    navigation,
    commands,
    notices,
  }: Pick<SidebarOptions, "state" | "sessions" | "t" | "catalog" | "display" | "navigation" | "commands" | "notices">,
  discardSessionPin: (id: string) => void,
  renderThreads: () => void,
) {
  const deleting = new Set<string>();
  async function confirmDelete(thread: SidebarSession, trigger: HTMLElement) {
    const title = display.titleOf(thread);
    const fromWorkbench = trigger.matches('[data-wb="session-options"]');
    if (
      !(await confirmAction({
        title: "sessions.deleteSession2",
        message: harnessId(thread.id)
          ? "sessions.deleteHarnessMessage"
          : "sessions.titleAndItsDescendantSessionsWillBePermanentlyDeletedThis",
        values: { title },
        confirmText: "sessions.deleteSession",
        cancelText: "common.cancel",
        returnFocus: () =>
          trigger.isConnected
            ? trigger
            : fromWorkbench
              ? findElement(workbenchSessionOptions(thread.id))
              : findElement(
                  ".thread-options",
                  [...requireElement("#threadList").querySelectorAll<HTMLElement>(".thread-item")].find(
                    (row) => row.dataset.id === thread.id,
                  ),
                ),
      }))
    )
      return;
    try {
      await commands.deleteSession(thread.id);
      notices.removePersistentError(`session-delete:${thread.id}`);
      commands.cleanupDeletedSession(thread.id);
      catalog?.discardHistorySession(thread.id);
      discardSessionPin(thread.id);
      if (state.active?.id === thread.id)
        navigation.startNewTask({ saveCurrentDraft: false, keepRoute: fromWorkbench });
      await commands.removeCachedConversation(thread.id);
      sessions.removeSummary(thread.id);
      await commands.refreshThreadList();
      renderThreads();
      notices.toast(t("sessions.threadDeleted"));
    } catch (error) {
      console.error("Could not delete thread", error);
      const message = errorMessage(error) || t("errors.couldNotDeleteThread");
      notices.addPersistentError(message, { key: `session-delete:${thread.id}` });
    }
  }
  return async function deleteSession(thread: SidebarSession, trigger: HTMLElement) {
    if (!thread.id || deleting.has(thread.id)) return;
    deleting.add(thread.id);
    try {
      await confirmDelete(thread, trigger);
    } finally {
      deleting.delete(thread.id);
    }
  };
}
