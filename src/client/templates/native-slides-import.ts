import type { Translate } from "../../shared/i18n/messages.js";
import type {
  NativeSlidesInput,
  NativeSlidesSourceReference,
  NativeSlidesDefinition,
  NativeSlidesProposal,
  NativeSlidesReview,
} from "../../shared/slides/registry.js";
import { setMessageHtml } from "../i18n/index.js";

import { paintTemplateImportNotice, TemplateImportSession } from "./import-session.js";
import { PluginApiError } from "../plugins/api.js";
import { captureNativePackageFields } from "./native-package-fields.js";
import { nativeSlidesApi as api } from "./native-slides-api.js";
import { createNativeSlidesMapping } from "./native-slides-mapping.js";
import { nativeSlidesImportFrame, nativeSlidesApprovalFrame } from "./native-slides-import-views.js";

/** Editing invalidates review, while an accepted command keeps its operation identity for response-loss retry. */
export function createNativeSlidesImport(t: Translate, host: HTMLElement, changed: () => void) {
  let source: NativeSlidesSourceReference | null = null,
    proposal: NativeSlidesProposal | null = null,
    base: NativeSlidesDefinition | null = null;
  let mapping: ReturnType<typeof createNativeSlidesMapping> | null = null;
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const customizing = () => !proposal?.definition || !!get<HTMLInputElement>("[data-office-customize]")?.checked;
  const notice = (text: string, failed = false) => paintTemplateImportNotice(host, "data-office-notice", text, failed);
  function invalidate() {
    session.clearApproval();
    notice("");
  }
  function controls(busy: boolean) {
    host.setAttribute("aria-busy", String(busy));
    const fields = get<HTMLFieldSetElement>("[data-office-definition]");
    if (fields) {
      fields.disabled = busy || !customizing();
      fields.hidden = !customizing();
    }
    for (const node of host.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      "[data-office-customize], [data-office-review], [data-office-accept] input, [data-office-accept] button",
    ))
      node.disabled = busy;
  }
  const session = new TemplateImportSession<{ input: NativeSlidesInput; value: NativeSlidesReview }>(t, {
    controls,
    notice,
    changed,
    errorMessage: "plugins.packageUnavailable",
    showApproval: (approval) =>
      setMessageHtml(get("[data-office-approval]"), nativeSlidesApprovalFrame(t, approval.value)),
    clearApproval: () => get("[data-office-approval]")?.replaceChildren(),
  });
  function ensureMapping() {
    if (!mapping && source && proposal && base)
      mapping = createNativeSlidesMapping(
        t,
        get("[data-office-mapping]"),
        source,
        proposal.original,
        base.mapping,
        invalidate,
      );
  }
  function capture(): NativeSlidesInput {
    if (!source || !proposal || !base) throw new PluginApiError(400, { messageId: "templates.officeInvalidPackage" });
    if (!customizing()) return { source, definition: null };
    ensureMapping();
    const value = (field: string) =>
      get<HTMLInputElement | HTMLTextAreaElement>(`[data-office-field="${field}"]`).value;
    try {
      return {
        source,
        definition: {
          settings: {
            ...base.settings,
            ...captureNativePackageFields(base.settings, value),
            license: value("license").trim(),
          },
          mapping: mapping!.snapshot(),
          licenseText: value("licenseText"),
          readmeText: value("readmeText"),
        },
      };
    } catch {
      throw new PluginApiError(400, { messageId: "templates.officeInvalidMapping" });
    }
  }
  host.oninput = (event) => {
    if (
      !session.busy &&
      event.target instanceof Element &&
      event.target.matches("[data-office-field], [data-office-map], [data-office-slot]")
    )
      invalidate();
  };
  host.onchange = (event) => {
    if (!session.busy && event.target instanceof Element && event.target.matches("[data-office-customize]")) {
      invalidate();
      controls(session.busy);
      if (customizing()) ensureMapping();
    }
  };
  host.onsubmit = (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target.matches("[data-office-settings]"))
      void session.review(async () => {
        const input = capture();
        return { input, value: await api.review(input) };
      });
    else if (event.target.matches("[data-office-accept]") && get<HTMLInputElement>("[data-office-license]")?.checked)
      void session.install((accepted, operationId) => api.install(accepted.input, accepted.value, operationId));
  };
  function reset() {
    session.reset();
    mapping?.dispose();
    mapping = null;
    source = proposal = base = null;
    host.replaceChildren();
    host.hidden = true;
  }
  return {
    reset,
    load(reference: NativeSlidesSourceReference) {
      reset();
      source = Object.freeze({ ...reference, selection: Object.freeze({ ...reference.selection }) });
      host.hidden = false;
      host.textContent = t("plugins.working");
      return session.load(
        () => api.prepare(source!),
        (value) => {
          proposal = value;
          base = value.definition || {
            settings: {
              schema: 1,
              id: "powerpoint." + value.original.source.sha256.slice(0, 12),
              version: "1.0.0",
              name: { en: "PowerPoint template" },
              description: { en: "Imported PowerPoint template" },
              publisher: "",
              license: "LicenseRef-Private",
            },
            mapping: { schema: "panda.powerpoint-mapping/v1", sourceSha256: value.original.source.sha256, slots: [] },
            licenseText: "",
            readmeText: "",
          };
          setMessageHtml(host, nativeSlidesImportFrame(t, value, base));
          if (!value.definition) ensureMapping();
          notice("");
        },
      );
    },
  };
}
