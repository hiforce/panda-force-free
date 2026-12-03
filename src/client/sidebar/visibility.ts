import { errorMessage } from "../../shared/errors.js";
import { requireElement } from "../core/dom.js";
import { localizeText } from "../i18n/index.js";
import type { SidebarOptions, SidebarVisibility } from "./contracts.js";
import type { SidebarPreferences } from "./preferences.js";

export function createSidebarVisibility(
  { visibility, t, notices }: Pick<SidebarOptions, "visibility" | "t" | "notices">,
  preference: SidebarPreferences,
  render: () => void,
) {
  let snapshot: SidebarVisibility = visibility.initial ?? { revision: -1, hiddenProjects: {} };
  let confirmed = false;
  let updatedAt = 0;
  let pending: Promise<void> | null = null;

  function apply(next: SidebarVisibility) {
    if (
      !Number.isSafeInteger(next?.revision) ||
      next.revision < 0 ||
      (confirmed && next.revision <= snapshot.revision) ||
      !next.hiddenProjects
    )
      return;
    for (const key of Object.keys(snapshot.hiddenProjects)) {
      if (!Object.hasOwn(next.hiddenProjects, key)) {
        preference.expansion[key] = true;
        preference.limits.delete(key);
        if (notices.getToastProject() === key) notices.dismissToast();
      }
    }
    confirmed = true;
    updatedAt = Date.now();
    snapshot = { revision: next.revision, hiddenProjects: next.hiddenProjects };
    visibility.saved?.(snapshot);
    preference.saveExpansion();
    render();
  }

  function load() {
    if (pending) return pending;
    if (confirmed && Date.now() - updatedAt < 5000) return Promise.resolve();
    pending = (async () => {
      try {
        apply(await visibility.read());
      } catch (error) {
        if (snapshot.revision < 0)
          localizeText(requireElement("#threadList"), "errors.couldNotLoadProjects", undefined, t);
        throw error;
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  }

  async function setHidden(project: string, hidden: boolean, expectedHiddenAt?: number) {
    const next = await visibility.write(project, hidden, expectedHiddenAt).catch((error: unknown) => {
      throw new Error(t(hidden ? "errors.couldNotHideProject" : "errors.couldNotRestoreProject"), { cause: error });
    });
    apply(next);
    return next;
  }

  async function hide(project: string) {
    try {
      const next = await setHidden(project, true);
      const hiddenAt = next.hiddenProjects[project]?.hiddenAt;
      if (snapshot.hiddenProjects[project]?.hiddenAt !== hiddenAt || !hiddenAt) return;
      requireElement("#newTask").focus();
      notices.toast(t("sessions.projectHiddenCreatingANewSessionWillShowItAgain"), 8000, {
        project,
        label: t("sessions.undo"),
        run: async () => {
          try {
            await setHidden(project, false, hiddenAt);
            notices.toast(
              t(snapshot.hiddenProjects[project] ? "common.projectIsStillHidden" : "common.projectRestored"),
            );
          } catch (error) {
            notices.addPersistentError(errorMessage(error));
          }
        },
      });
    } catch (error) {
      notices.addPersistentError(errorMessage(error));
    }
  }

  return {
    load,
    apply,
    setHidden,
    hide,
    get snapshot() {
      return snapshot;
    },
  };
}
