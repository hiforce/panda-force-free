import type { DocumentRecord } from "../../../shared/documents/contracts.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import type { DocumentPublicationActions } from "../action-port.js";
import type { DocumentDialogs } from "../dialogs.js";
import { DocumentDrafts } from "../drafts.js";
import type { DocumentEditorPort } from "../editor-port.js";
import { DocumentEditor } from "../editor.js";
import { FileDocumentEditor } from "../files/editor.js";
import type { DocumentModal } from "../modal.js";
import { DocumentResources } from "../resources.js";

export interface AuthoringStorageCapabilities {
  storage: "files" | "legacy";
  websiteConfiguration?: boolean;
}

/** Selects the editor adapter for the acquired workspace capabilities. */
export class AuthoringEditorHost {
  private editor: DocumentEditorPort;

  constructor(
    private readonly options: {
      t: Translate;
      identityKey: string;
      modal: DocumentModal;
      dialogs: DocumentDialogs;
      publishing: DocumentPublicationActions;
      callbacks: { saved(record: DocumentRecord): void; failed(error: unknown): void; changed(): void };
    },
  ) {
    this.editor = this.legacy();
  }

  get current(): DocumentEditorPort {
    return this.editor;
  }

  open(
    host: HTMLElement,
    project: string,
    capabilities: AuthoringStorageCapabilities,
    reader?: { commands: HTMLElement; title: HTMLElement },
  ) {
    const { t, identityKey, modal, dialogs, callbacks, publishing } = this.options;
    this.editor =
      capabilities.storage === "files"
        ? new FileDocumentEditor({
            t,
            identity: identityKey,
            project,
            modal,
            dialogs,
            saved: callbacks.saved,
            error: callbacks.failed,
            changedState: callbacks.changed,
            publishing: capabilities.websiteConfiguration ? publishing : undefined,
            toolbar: reader,
          })
        : this.legacy();
    this.editor.mount(host);
  }

  private legacy(): DocumentEditorPort {
    const { t, identityKey, modal, dialogs, callbacks, publishing } = this.options;
    return new DocumentEditor({
      t,
      drafts: new DocumentDrafts(identityKey),
      dialogs,
      saved: callbacks.saved,
      error: callbacks.failed,
      resources: new DocumentResources(t, modal),
      publishing,
      authoring: true,
      autosave: true,
      stateChanged: callbacks.changed,
    });
  }
}
