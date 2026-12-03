import type { Translate } from "../../shared/i18n/messages.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { documentResourcesApi } from "./api.js";
import type { DocumentDialogs } from "./dialogs.js";
import {
  type DocumentEditorSurface,
  presentDocumentContentActions,
  presentDocumentReaderTitle,
} from "./editor-bindings.js";
import type { RevisionEditorSession } from "./revision-session.js";
import { action } from "./views.js";

type RevisionStatus = {
  session: Pick<RevisionEditorSession, "draft" | "changed" | "operation" | "conflict">;
  stateChanged?(): void;
  editing: boolean;
  rich: DocumentEditorSurface["rich"];
};

export function presentRevisionEditorStatus(host: HTMLElement, t: Translate, status: RevisionStatus) {
  const { session, rich } = status;
  const { draft, operation, changed, conflict } = session;
  presentDocumentReaderTitle(host, draft.title);
  localizeText(
    host.querySelector("#documentSaveState"),
    operation === "save"
      ? "documents.saving"
      : changed
        ? "documents.unsaved"
        : draft.body
          ? "documents.lastSaved"
          : "documents.saved",
    undefined,
    t,
  );
  status.stateChanged?.();
  presentDocumentContentActions(host, t, {
    insertReady: rich?.ready === true && status.editing,
    changed,
    saving: !!operation || !!rich?.uploading,
    publishLabel: draft.body ? "documents.publishDocument" : "publishing.open",
  });
  const language = host.querySelector<HTMLElement>("#documentLanguage");
  if (language) language.textContent = draft.locale;
  const importing = host.querySelector<HTMLButtonElement>('[data-doc-action="import-images"]');
  if (importing) {
    localizeText(
      importing,
      operation === "images" ? "documents.importingImages" : "documents.importImages",
      undefined,
      t,
    );
    importing.disabled = !!operation || changed;
    importing.title = t(changed ? "documents.saveBeforeImport" : "documents.importImageHint");
  }
  const save = host.querySelector<HTMLButtonElement>('[data-doc-action="save"]');
  if (save) {
    save.disabled = !!operation || !!rich?.uploading || !changed || conflict;
    localizeText(save, operation === "save" ? "documents.saving" : "documents.save", undefined, t);
  }
  if (conflict && !host.querySelector(".document-conflict")) {
    const notice = document.createElement("div");
    notice.className = "document-conflict";
    setMessageHtml(notice, `<p>${t("documents.conflict")}</p>${action(t, "documents.reload", "review")}`);
    host.prepend(notice);
  }
}

export function mountRevisionEditorSurface(options: {
  host: HTMLElement;
  surface: DocumentEditorSurface;
  session: Pick<RevisionEditorSession, "draft" | "id">;
  dialogs: Pick<DocumentDialogs, "link">;
  editable: boolean;
  t: Translate;
  current(): boolean;
  ready(): void;
  changed(): void;
  error(error: unknown): void;
}) {
  const { host, surface, session, dialogs, editable, t, ready, changed, error, current } = options;
  const { draft, id } = session;
  if (!draft.body) return;
  surface.mount(
    host,
    {
      body: draft.body,
      content: draft.content,
      editable,
      t,
      ready,
      changed,
      error,
      upload: async (file) => (await documentResourcesApi.upload(id, file)).asset,
      link: (value) => dialogs.link(value),
    },
    current,
  );
  ready();
}

export function presentRevisionDraftFields(
  host: HTMLElement | null,
  draft: Pick<RevisionEditorSession["draft"], "title" | "locale">,
  resize: () => void,
) {
  const title = host?.querySelector<HTMLInputElement | HTMLTextAreaElement>("#documentTitle");
  if (title && title.value !== draft.title) {
    title.value = draft.title;
    resize();
  }
  const locale = host?.querySelector<HTMLInputElement>("#documentLocale");
  if (locale && locale.value !== draft.locale) locale.value = draft.locale;
}
