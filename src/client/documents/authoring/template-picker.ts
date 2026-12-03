import type { Translate } from "../../../shared/i18n/messages.js";
import type { ManagedTemplate } from "../../../shared/templates/catalog.js";
import type { PortableTemplateManifest } from "../../../shared/templates/portable/contracts.js";
import type { DocumentLayoutTemplate, RichDocumentLayoutTemplate } from "../../../shared/templates/types/contracts.js";
import type { TreeIntent } from "./tree-api.js";
import type { DocumentTreeMutation } from "../../../shared/documents/navigation.js";
import { escapeHtml as e } from "../../../shared/html.js";
import { setMessageHtml, localizeText, errorText } from "../../i18n/index.js";

import { presentationText } from "../../../shared/presentation/labels.js";
import { DocumentModal } from "../modal.js";
import { AsyncViewState } from "../../core/async-view-state.js";
import { SearchResults } from "../../ui/search-results.js";
import { applicationFields, readApplicationFields } from "./template-fields.js";
import type { AuthoringTemplateCatalog } from "./integrations.js";

type Selection = {
  reference: { id: string; version: string; digest: string };
  manifest: PortableTemplateManifest;
  model: DocumentLayoutTemplate | RichDocumentLayoutTemplate;
};
/** Discovery and form lifetime stay local; the existing tree session owns creation identity, durable retry and navigation. */
export class DocumentTemplatePicker {
  private readonly modal: DocumentModal;
  constructor(
    private readonly t: Translate,
    private readonly templates: AuthoringTemplateCatalog,
  ) {
    this.modal = new DocumentModal(t, "documentTemplatePicker");
  }
  close() {
    this.modal.close();
  }
  async open(
    parentId: string | null,
    create: (intent: Extract<TreeIntent, { kind: "create-template" }>) => Promise<DocumentTreeMutation | null>,
  ) {
    const { t, modal, templates } = this;
    const previews = new AsyncViewState();
    let selection: Selection | null = null,
      cursor: string | null = null,
      creating = false;
    const pending = modal.form(
      t("templates.createDocumentFromTemplate"),
      `<p>${e(t("templates.documentApplicationHint"))}</p><div class="document-template-picker"><section><label for="documentTemplateSearch">${e(t("templates.search"))}</label><input id="documentTemplateSearch" type="search" maxlength="200" autocomplete="off"><p data-picker-notice role="status"></p><div data-picker-choices></div><button type="button" class="wb-button" data-picker-more hidden>${e(t("templates.loadMore"))}</button><button type="button" class="wb-button" data-picker-retry hidden>${e(t("common.retry"))}</button></section><section><div data-picker-fields></div><details data-picker-preview hidden><summary>${e(t("templates.structurePreview"))}</summary><div></div></details></section></div>`,
      t("templates.createEditableDocument"),
      async (fields) => {
        if (!selection || creating) return null;
        const intent: Extract<TreeIntent, { kind: "create-template" }> = {
          kind: "create-template",
          title: fields.title!,
          locale: document.documentElement.lang || "en",
          parentId,
          template: selection.reference,
          values: readApplicationFields(fields, selection.manifest, selection.model),
        };
        creating = true;
        dialog.setAttribute("aria-busy", "true");
        const inputs = [
          ...dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>(
            "input,select,textarea,.document-template-choice,[data-picker-more],[data-picker-retry]",
          ),
        ];
        for (const node of inputs) node.disabled = true;
        try {
          return await create(intent);
        } finally {
          creating = false;
          if (current()) {
            dialog.setAttribute("aria-busy", "false");
            for (const node of inputs) node.disabled = false;
          }
        }
      },
      { canSubmit: () => !!selection && !creating },
    );
    const generation = modal.generation,
      dialog = modal.element;
    dialog.classList.add("document-template-dialog");
    dialog.setAttribute("aria-busy", "false");
    const get = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!,
      search = get<HTMLInputElement>("#documentTemplateSearch"),
      choices = get("[data-picker-choices]"),
      more = get<HTMLButtonElement>("[data-picker-more]"),
      retry = get<HTMLButtonElement>("[data-picker-retry]"),
      submit = get<HTMLButtonElement>('[type="submit"]'),
      current = () => generation === modal.generation && dialog.open;
    const results = new SearchResults({ list: choices, status: get("[data-picker-notice]"), more, retry }, current, t);
    const notice = (text: string) => {
      if (current()) get("[data-picker-notice]").textContent = text;
    };
    const error = (reason: unknown) =>
      notice(errorText(templates.errorPayload(reason), t, "plugins.packageUnavailable"));
    const name = (entry: ManagedTemplate) => presentationText(t, entry.label, "name", document.documentElement.lang);
    const select = async (entry: ManagedTemplate) => {
      const ref = entry.reference;
      if (creating || ref.registry !== "portable") return;
      const preview = previews.start();
      selection = null;
      submit.disabled = true;
      get("[data-picker-fields]").replaceChildren();
      const details = get<HTMLDetailsElement>("[data-picker-preview]");
      const host = details.querySelector<HTMLElement>("div")!;
      details.ontoggle = null;
      details.open = false;
      details.hidden = true;
      host.replaceChildren();
      notice(t("documents.loading"));
      try {
        const reference = { id: ref.id, version: ref.version, digest: ref.digest },
          value = await templates.preview(reference, preview.signal);
        if (!current() || !preview.isCurrent()) return;
        selection = { reference, manifest: value.manifest, model: value.model };
        setMessageHtml(
          get("[data-picker-fields]"),
          `<h3>${e(name(entry))}</h3><p>${e(ref.version)}</p><label for="document-template-title">${e(t("documents.articleTitle"))}</label><input id="document-template-title" name="document-title" required maxlength="200" value="${e(t("documents.untitled"))}">${applicationFields(t, value.manifest, value.model)}`,
        );
        submit.disabled = false;
        notice("");
        for (const button of choices.querySelectorAll<HTMLButtonElement>("button"))
          button.setAttribute("aria-pressed", String(button.dataset.templateKey === entry.key));
        details.hidden = false;
        let rendered = false;
        details.ontoggle = () => {
          if (!details.open || rendered) return;
          rendered = true;
          void value
            .preparePreview()
            .then((render) => {
              if (current() && preview.isCurrent()) render(host);
            })
            .catch((reason) => {
              if (current() && preview.isCurrent()) {
                rendered = false;
                error(reason);
              }
            });
        };
        get<HTMLInputElement>("#document-template-title").focus({ preventScroll: true });
      } catch (reason) {
        if (current() && preview.isCurrent()) error(reason);
      }
    };
    const list = async (append = false) => {
      const read = results.start("documents.loading");
      try {
        const page = await templates.list(search.value.trim(), append ? cursor : null, read.signal);
        if (!read.current()) return;
        if (!append) choices.replaceChildren();
        for (const entry of page.templates) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "document-template-choice";
          button.disabled = creating;
          button.dataset.templateKey = entry.key;
          setMessageHtml(
            button,
            `<strong>${e(name(entry))}</strong><span>${e(presentationText(t, entry.label, "description", document.documentElement.lang))}</span><small>${e(entry.reference.version)} · ${e(entry.license || "")}</small>`,
          );
          button.onclick = () => {
            void select(entry);
          };
          choices.append(button);
        }
        cursor = page.nextCursor;
        results.page(!!cursor, page.total ? null : "templates.noDocumentTemplates");
      } catch (reason) {
        if (read.current())
          results.failedText(errorText(templates.errorPayload(reason), t, "plugins.packageUnavailable"), () => {
            if (!creating) void list(append);
          });
      } finally {
        if (read.current()) results.settled(creating);
      }
    };
    search.oninput = () => {
      cursor = null;
      results.schedule(() => void list(), 250, "documents.loading");
    };
    more.onclick = () => {
      if (cursor) void list(true);
    };
    localizeText(dialog.querySelector("h2"), "templates.createDocumentFromTemplate", undefined, t);
    localizeText(submit, "templates.createEditableDocument", undefined, t);
    void list();
    const result = await pending;
    results.cancel();
    previews.cancel();
    return result;
  }
}
