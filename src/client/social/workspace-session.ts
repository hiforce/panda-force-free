import type { Translate } from "../../shared/i18n/messages.js";
import { AccountApiError, accountsApi } from "../accounts/api.js";
import type { AccountEditor } from "../accounts/controller.js";
import { errorText } from "../i18n/index.js";
import { SocialApiError, socialApi } from "./api.js";
import { createSocialPublicationCommands } from "./workspace-commands.js";
import { SocialPublicationHistory } from "./workspace-history.js";
import type { SocialPublicationView } from "./workspace-view.js";

/** One open publication workspace owns its reads, polling and mutation feedback. */
export function createSocialPublicationSession({
  spaceId,
  variantId,
  view,
  editor,
  t,
}: {
  spaceId: string;
  variantId: string;
  view: SocialPublicationView;
  editor: AccountEditor;
  t: Translate;
}) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const history = new SocialPublicationHistory(signal);
  const commands = createSocialPublicationCommands(variantId);
  const readSignal = () => AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  let context: Awaited<ReturnType<typeof socialApi.context>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = true;
  let polling = false;

  function report(error: unknown) {
    if (signal.aborted) return;
    view.notice(
      errorText(
        error instanceof SocialApiError || error instanceof AccountApiError ? error.payload : null,
        t,
        "delivery.unavailable",
      ),
    );
  }

  function syncControls() {
    if (!signal.aborted) view.syncControls(busy);
  }

  function draw() {
    if (signal.aborted) return;
    view.draw(history.records, history.selected, history.current);
    syncControls();
  }

  async function refreshAccounts() {
    if (!context) return;
    const result = await accountsApi.list(context.projectId, readSignal());
    if (signal.aborted) return;
    view.accounts(result.accounts);
    syncControls();
  }

  async function refresh() {
    if (context && (await history.refresh(spaceId, context.sourceProjectId))) draw();
  }

  function schedulePoll() {
    clearTimeout(timer);
    if (signal.aborted || busy || polling || document.hidden || !history.pending) return;
    timer = setTimeout(() => {
      if (signal.aborted || busy || document.hidden || !history.pending) return;
      polling = true;
      void refresh()
        .catch(report)
        .finally(() => {
          polling = false;
          schedulePoll();
        });
    }, 2000);
  }

  function finish() {
    if (signal.aborted) return;
    busy = false;
    syncControls();
    schedulePoll();
  }

  async function initialize() {
    const selectedContext = await socialApi.context(variantId, readSignal());
    if (signal.aborted) return;
    if (selectedContext.spaceId !== spaceId) throw Error("Publication context changed");
    context = selectedContext;
    await Promise.all([refreshAccounts(), refresh()]);
  }

  async function start() {
    syncControls();
    view.notice(t("delivery.loading"));
    try {
      await initialize();
      if (!signal.aborted) view.notice("");
    } catch (error) {
      report(error);
    } finally {
      finish();
    }
  }

  async function updatePublication(action: string, button: HTMLButtonElement) {
    const selected = history.current;
    const record =
      action === "prepare"
        ? await commands.prepare(view.target.value)
        : selected && (await commands.apply(action, button, selected, view.acceptsSubmission));
    if (signal.aborted) return;
    if (record) history.remember(record);
    if (action === "prepare" || selected) await refresh();
  }

  async function act(action: string, button: HTMLButtonElement) {
    if (!context) {
      await initialize();
      if (signal.aborted || action === "refresh" || action === "refresh-accounts") return;
    }
    switch (action) {
      case "select":
        history.select(button.dataset.id!);
        draw();
        return;
      case "related": {
        const { publication } = await socialApi.detail(button.dataset.kind!, button.dataset.id!, readSignal());
        if (signal.aborted) return;
        history.remember(publication);
        draw();
        return;
      }
      case "accounts":
        if (context) {
          view.showAccounts(true);
          await editor.mount(view.accountSettings, context.projectId);
        }
        return;
      case "back":
        editor.close();
        view.showAccounts(false);
        return refreshAccounts();
      case "refresh-accounts":
        return refreshAccounts();
      case "refresh":
        return refresh();
      default:
        return updatePublication(action, button);
    }
  }

  document.addEventListener("visibilitychange", schedulePoll, { signal });
  return {
    start,
    syncControls,
    async run(action: string, button: HTMLButtonElement) {
      if (signal.aborted || busy) return;
      busy = true;
      clearTimeout(timer);
      history.cancelRead();
      syncControls();
      view.notice(t("delivery.working"));
      try {
        await act(action, button);
        if (!signal.aborted) view.notice("");
      } catch (error) {
        report(error);
      } finally {
        finish();
      }
    },
    close() {
      lifetime.abort();
      clearTimeout(timer);
      history.cancelRead();
    },
  };
}
