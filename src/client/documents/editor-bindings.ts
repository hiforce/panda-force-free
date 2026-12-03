import type { DocumentRevision } from "../../shared/documents/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { RichDocumentSurface } from "./rich-surface.js";
import { DocumentTitleLayout } from "./title-layout.js";

interface EditorHostActions {
  capture(): void;
  save(): Promise<unknown>;
  focus(): void;
  action(name: string): Promise<unknown>;
  error(error: unknown): void;
}

/** One mounted editor may change documents and render anew without giving up a pending local write. */
export class DocumentEditorViewLifetime {
  private mountedHost: HTMLElement | null = null;
  private listeners: AbortController | null = null;
  private selection = 0;
  private render = 0;

  get host() {
    return this.mountedHost;
  }

  mount(host: HTMLElement, actions: EditorHostActions, toolbar?: HTMLElement): AbortSignal {
    this.detach();
    this.mountedHost = host;
    const Controller = host.ownerDocument.defaultView?.AbortController ?? AbortController;
    const controller = new Controller();
    this.listeners = controller;
    const currentError = (run: () => Promise<unknown>) => {
      const current = this.selected();
      return run().catch((error: unknown) => {
        if (current()) actions.error(error);
      });
    };
    const scoped: EditorHostActions = {
      ...actions,
      save: () => currentError(() => actions.save()),
      action: (name) => currentError(() => actions.action(name)),
    };
    bindDocumentEditorHost(host, controller.signal, scoped);
    if (toolbar) bindDocumentEditorHost(toolbar, controller.signal, scoped);
    return controller.signal;
  }

  detach() {
    this.listeners?.abort();
    this.listeners = null;
    this.mountedHost = null;
    this.advance();
  }

  advance() {
    this.selection++;
    return this.selected();
  }

  selected() {
    const selection = this.selection;
    return () => selection === this.selection;
  }

  async read<T>(operation: () => Promise<T>, current: () => boolean) {
    try {
      return await operation();
    } catch (error) {
      if (current()) throw error;
    }
  }

  guarded<Args extends unknown[]>(current: () => boolean, callback: (...args: Args) => void) {
    return (...args: Args) => {
      if (current()) callback(...args);
    };
  }

  async complete<T>(operation: () => Promise<T>, apply: (result: T) => void) {
    const current = this.selected();
    const result = await operation();
    if (current()) apply(result);
  }

  rendered() {
    const selected = this.selected();
    const render = ++this.render;
    return () => render === this.render && selected();
  }
}

type SurfaceOptions = Omit<ConstructorParameters<typeof RichDocumentSurface>[1], "toolbarHost">;

/** Owns the editable canvas and its title measurement for the mounted view. */
export class DocumentEditorSurface {
  readonly title = new DocumentTitleLayout();
  private surface: RichDocumentSurface | null = null;

  get rich() {
    return this.surface;
  }

  mount(host: HTMLElement, options: SurfaceOptions, isRendered: () => boolean) {
    this.title.mount(host);
    this.surface = new RichDocumentSurface(host.querySelector<HTMLElement>("#documentRichEditor")!, {
      ...options,
      toolbarHost: host.querySelector<HTMLElement>("#documentToolbarSlot") ?? undefined,
      ready: () => {
        if (isRendered()) options.ready();
      },
      changed: () => {
        if (isRendered()) options.changed();
      },
      error: (error) => {
        if (isRendered()) options.error(error);
      },
    });
  }

  fields(host: HTMLElement) {
    return readDocumentEditorFields(host, this.surface?.snapshot());
  }

  reset() {
    this.title.close();
    this.surface?.destroy();
    this.surface = null;
  }
}

/** Shared DOM interactions own no draft, network, toolbar runtime or persistence state. */
export function bindDocumentEditorHost(host: HTMLElement, signal: AbortSignal, actions: EditorHostActions): void {
  const ElementClass = host.ownerDocument.defaultView?.Element ?? Element;
  host.addEventListener(
    "input",
    (event) => {
      const target = event.target;
      if (!(target instanceof ElementClass)) return;
      if (target.matches("textarea#documentTitle")) {
        const title = target as HTMLTextAreaElement;
        if (/[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, " ");
      }
      if (!target.closest(".document-rich-shell")) actions.capture();
    },
    { signal },
  );
  host.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) return;
      if (
        event.key === "Enter" &&
        event.target instanceof ElementClass &&
        event.target.matches("textarea#documentTitle")
      ) {
        event.preventDefault();
        actions.focus();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void actions.save().catch(actions.error);
      }
    },
    { signal },
  );
  host.addEventListener(
    "click",
    (event) => {
      const trigger =
        event.target instanceof ElementClass ? event.target.closest<HTMLButtonElement>("[data-doc-action]") : null;
      if (!trigger || trigger.disabled) return;
      const menu = trigger.closest<HTMLDetailsElement>(".document-editor-more");
      if (menu) {
        menu.open = false;
        if (menu.classList.contains("creative-reader-more"))
          menu.querySelector("summary")?.focus({ preventScroll: true });
      }
      void actions.action(trigger.dataset.docAction || "").catch(actions.error);
    },
    { signal },
  );
}

export function presentDocumentReaderTitle(host: HTMLElement, title: string) {
  const heading = host.querySelector("#documentReadTitle");
  if (heading) heading.textContent = title;
}

export function presentDocumentRevision(host: HTMLElement | null, revision: number, t: Translate) {
  localizeText(host?.querySelector(".document-revision"), "documents.revision", { number: revision }, t);
}

export function presentDocumentContentActions(
  host: HTMLElement,
  t: Translate,
  {
    insertReady,
    changed,
    saving,
    publishLabel,
  }: {
    insertReady: boolean;
    changed: boolean;
    saving: boolean;
    publishLabel: MessageId;
  },
) {
  const insert = host.querySelector<HTMLButtonElement>('[data-doc-action="insert-content"]');
  if (insert) insert.disabled = !insertReady;
  const publish = host.querySelector<HTMLButtonElement>('[data-doc-action="publishing"]');
  if (publish) {
    publish.disabled = changed || saving;
    publish.title = t(changed ? "publishing.saveFirst" : publishLabel);
  }
}

/** Project the visible editing mode and title affordance for either document backing store. */
export function presentDocumentEditorMode(host: HTMLElement, reading: boolean, t: Translate) {
  host.classList.toggle("document-reading", reading);
  host.classList.toggle("document-editing", !reading);
  host.querySelector<HTMLInputElement | HTMLTextAreaElement>("#documentTitle")!.readOnly = reading;
  localizeText(
    host.querySelector("#documentModeLabel"),
    reading ? "documents.readingMode" : "documents.editingMode",
    undefined,
    t,
  );
}

export function presentDocumentPreviewButton(host: HTMLElement, reading: boolean, t: Translate) {
  localizeText(
    host.querySelector('[data-doc-action="preview"]'),
    reading ? "documents.read" : "documents.doneEditing",
    undefined,
    t,
  );
}

export function presentMarkdownSource(host: HTMLElement, reading: boolean, previewHtml: () => string) {
  const target = host.querySelector<HTMLElement>("#documentPreview")!;
  target.hidden = !reading;
  host.querySelector<HTMLElement>("#documentSource")!.hidden = reading;
  if (reading) setMessageHtml(target, previewHtml());
}

export function readDocumentEditorFields(host: HTMLElement, rich?: Pick<DocumentRevision, "body" | "content">) {
  return {
    title: host.querySelector<HTMLInputElement | HTMLTextAreaElement>("#documentTitle")!.value,
    locale: host.querySelector<HTMLInputElement>("#documentLocale")!.value,
    ...(rich || { content: host.querySelector<HTMLTextAreaElement>("#documentSource")!.value }),
  };
}

export function downloadDocumentMarkdown(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = (title.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").trim() || "document") + ".md";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
