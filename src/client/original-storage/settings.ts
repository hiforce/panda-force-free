import { SettingsPageLifetime } from "../ui/settings-page-lifetime.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import type {
  OriginalStorageSettings,
  OriginalStorageMutation,
  OriginalStorageOperation,
} from "../../shared/storage/contracts.js";
import { originalStorageErrorMessages } from "../../shared/storage/messages.js";
import { getBrowserI18n } from "../i18n/index.js";
import { originalStorageRequest, OriginalStorageRequestError } from "./api.js";
import { createOriginalStorageView, emptyOriginalStorageForm } from "./view.js";
import { listStorageConnections } from "../storage-connections/request.js";
import type {
  RegisteredStorageConnection,
  StorageProviderDescriptor,
} from "../../shared/storage/connection-catalog.js";

const recoveryKey = "pf-original-storage-save";
function recovery() {
  try {
    const value = JSON.parse(sessionStorage.getItem(recoveryKey) ?? "null");
    return value && /^[a-f0-9-]{36}$/.test(value.id) && Number.isSafeInteger(value.revision)
      ? { id: String(value.id), revision: Number(value.revision) }
      : null;
  } catch {
    return null;
  }
}
/** An uncertain write can be checked by its operation ID after the settings page closes. */
export function createOriginalStorageSettings(t: Translate) {
  const page = new SettingsPageLifetime();
  let view: ReturnType<typeof createOriginalStorageView> | null = null,
    settings: OriginalStorageSettings | null = null,
    connections: RegisteredStorageConnection[] | null = null,
    providerCatalog: readonly StorageProviderDescriptor[] = [],
    form = emptyOriginalStorageForm(),
    pending = recovery(),
    previous: OriginalStorageMutation | null = null,
    notice: MessageId | null = null,
    refreshNotice: MessageId | null = null,
    busy = false,
    formRevision = 0,
    feedbackAtSubmit = false;
  const viewState = () => ({
    form,
    connections,
    providerCatalog,
    pending: Boolean(pending),
    canRetry: Boolean(previous),
    busy,
    hasSettings: Boolean(settings),
    feedbackAtSubmit,
    notice,
    refreshNotice,
  });
  const readDraft = () => (form = view?.read(form) ?? form);
  const paintNotice = () => view?.paintNotice(viewState());
  const controls = () => view?.controls(viewState());
  const revealFeedback = () => view?.revealFeedback(viewState());
  function remember() {
    try {
      if (pending) sessionStorage.setItem(recoveryKey, JSON.stringify(pending));
      else sessionStorage.removeItem(recoveryKey);
    } catch {
      /* Receipt recovery remains available during this page lifetime. */
    }
  }
  function render(capture = true) {
    if (!view) return;
    if (capture) readDraft();
    view.render(viewState());
  }
  function adopt(value: OriginalStorageSettings) {
    settings = value;
    formRevision = value.revision;
    form = { kinds: [...value.kinds], profileId: value.mode === "s3" ? (value.activeProfileId ?? "") : "" };
  }
  async function load() {
    const [value, catalog] = await Promise.all([
      originalStorageRequest<OriginalStorageSettings>("", undefined, page.signal),
      listStorageConnections(page.signal),
    ]);
    return { value, connections: catalog.connections, providerCatalog: catalog.providerCatalog };
  }
  function showError(error: unknown, afterConfirmedReceipt = false) {
    const message =
      originalStorageErrorMessages[error instanceof OriginalStorageRequestError ? error.code : "storageUnavailable"];
    if (afterConfirmedReceipt) refreshNotice = message;
    else notice = message;
    paintNotice();
  }
  async function refresh(adoptForm = true, clearPending = false) {
    if (!view || busy) return;
    const current = page.epoch;
    busy = true;
    feedbackAtSubmit = false;
    refreshNotice = null;
    notice = "storage.loading";
    paintNotice();
    controls();
    try {
      const latest = await load();
      if (current !== page.epoch) return;
      const { value } = latest;
      connections = latest.connections;
      providerCatalog = latest.providerCatalog;
      if (adoptForm) adopt(value);
      else settings = value;
      if (clearPending) {
        pending = null;
        previous = null;
        remember();
      }
      notice = pending ? "storage.unknownSave" : value.revision !== formRevision ? "storage.errorConflict" : null;
      render(false);
    } catch (error) {
      if (current === page.epoch) showError(error);
    } finally {
      if (current === page.epoch) {
        busy = false;
        controls();
      }
    }
  }
  async function submit(repeat = false) {
    if (!view || busy || !settings || !connections || (pending && !repeat)) return;
    readDraft();
    notice = null;
    refreshNotice = null;
    feedbackAtSubmit = true;
    let input: OriginalStorageMutation;
    if (repeat) {
      if (!previous) return;
      input = previous;
    } else {
      const { profileId, kinds } = form;
      if (profileId && !kinds.length) notice = "storage.chooseKinds";
      else if (profileId && !connections.some((row) => row.id === profileId && row.provider !== "google-drive"))
        notice = "storage.missingDestination";
      if (notice) {
        paintNotice();
        revealFeedback();
        return;
      }
      input = {
        revision: formRevision,
        operationId: crypto.randomUUID(),
        action: "placement",
        kinds,
        ...(profileId ? { mode: "s3", profileId } : { mode: "local" }),
      };
    }
    previous = input;
    pending = { id: input.operationId, revision: input.revision };
    remember();
    const current = page.epoch;
    busy = true;
    render(false);
    try {
      const result = await originalStorageRequest<{ savedRevision: number; settings: OriginalStorageSettings }>(
        "",
        input,
        page.signal,
      );
      if (current !== page.epoch) return;
      adopt(result.settings);
      pending = null;
      previous = null;
      remember();
      notice = "storage.saved";
      render(false);
    } catch (error) {
      if (current !== page.epoch) return;
      if (error instanceof OriginalStorageRequestError && [400, 401, 403, 409, 413].includes(error.status)) {
        pending = null;
        previous = null;
        remember();
        showError(error);
      } else notice = "storage.unknownSave";
      render(false);
    } finally {
      if (current === page.epoch) {
        busy = false;
        controls();
        revealFeedback();
      }
    }
  }
  async function checkSave() {
    if (!view || busy || !pending) return;
    const current = page.epoch;
    refreshNotice = null;
    let confirmedNotSaved = false;
    busy = true;
    controls();
    try {
      const result = await originalStorageRequest<OriginalStorageOperation | null>(
        "/operations/" + pending.id,
        undefined,
        page.signal,
      );
      if (current !== page.epoch) return;
      if (result?.state === "saved") {
        const value = await originalStorageRequest<OriginalStorageSettings>("", undefined, page.signal);
        if (current !== page.epoch) return;
        adopt(value);
        pending = null;
        previous = null;
        remember();
        notice = "storage.saved";
      } else if (result?.state === "not-saved") {
        pending = null;
        previous = null;
        remember();
        confirmedNotSaved = true;
        notice = "storage.notSaved";
        render(false);
        const latest = await originalStorageRequest<OriginalStorageSettings>("", undefined, page.signal);
        if (current !== page.epoch) return;
        settings = latest;
      } else notice = "storage.pendingSave";
      render(false);
    } catch (error) {
      if (current === page.epoch) showError(error, confirmedNotSaved);
    } finally {
      if (current === page.epoch) {
        busy = false;
        controls();
        revealFeedback();
      }
    }
  }
  function hide() {
    page.invalidate();

    if (view) {
      readDraft();
      view.host.replaceChildren();
    }
    connections = null;
    providerCatalog = [];
    previous = null;
    notice = null;
    refreshNotice = null;
    feedbackAtSubmit = false;
    view = null;
    busy = false;
  }
  function show(element: HTMLElement) {
    if (view?.host === element) return;
    hide();
    view = createOriginalStorageView(element, t);
    page.renew();
    pending = recovery();
    render(false);
    view.listen(
      page.signal,
      readDraft,
      () => {
        void submit();
      },
      {
        reload: () => {
          void refresh();
        },
        current: () => {
          void refresh(true, true);
        },
        check: () => {
          void checkSave();
        },
        retry: () => {
          void submit(true);
        },
      },
    );
    void refresh(!settings);
  }
  getBrowserI18n().subscribe(() => render());
  return { show, hide };
}
