import type { Translate } from "../../shared/i18n/messages.js";
import type { BuildEngine } from "../../shared/builds/engines.js";
import type {
  NativeThemeSourceSelection,
  NativeThemeInput,
  NativeThemeProposal,
  NativeThemeReview,
} from "../../shared/templates/native/contracts.js";
import { nativeThemeSettings } from "../../shared/templates/native/settings.js";
import { setMessageHtml } from "../i18n/index.js";

import { PluginApiError } from "../plugins/api.js";
import { paintTemplateImportNotice, TemplateImportSession } from "./import-session.js";
import { captureNativePackageFields } from "./native-package-fields.js";
import { nativeThemeApi as api } from "./native-theme-api.js";
import { nativeThemeForm, nativeThemeApproval } from "./native-theme-views.js";

/** The form owns its edits and accepted retry identity; source polling never replaces it. */
export function createNativeThemeImport(t: Translate, host: HTMLElement, changed: () => void) {
  let source: NativeThemeSourceSelection | null = null;
  let proposal: NativeThemeProposal | null = null;
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  function reset() {
    session.reset();
    source = proposal = null;
    host.replaceChildren();
    host.hidden = true;
  }
  function controls(busy: boolean) {
    host.setAttribute("aria-busy", String(busy));
    for (const node of host.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>(
      "input,button,textarea",
    ))
      node.disabled = busy;
  }
  const notice = (text: string, failed = false) => paintTemplateImportNotice(host, "data-native-notice", text, failed);
  const session = new TemplateImportSession<{ input: NativeThemeInput; value: NativeThemeReview }>(t, {
    controls,
    notice,
    changed,
    errorMessage: "plugins.invalidPackage",
    showApproval: (approval) => setMessageHtml(get("[data-native-approval]"), nativeThemeApproval(t, approval.value)),
    clearApproval: () => get("[data-native-approval]")?.replaceChildren(),
  });
  function capture(): NativeThemeInput {
    const value = (name: string) =>
      get<HTMLInputElement | HTMLTextAreaElement>(`[data-native-field="${name}"]`).value.trim();
    if (!source || !proposal) throw new PluginApiError(400, { messageId: "plugins.invalidPackage" });
    return {
      source: { ...source },
      settings: nativeThemeSettings({
        ...proposal.settings,
        ...captureNativePackageFields(proposal.settings, value),
        license: { expression: value("license"), file: value("licenseFile") },
        readme: value("readme") || null,
        entry: proposal.settings.engine === "hexo" ? null : value("entry"),
        dependencies: JSON.parse(value("dependencies")),
      }),
    };
  }
  host.oninput = (event) => {
    if (event.target instanceof Element && event.target.matches("[data-native-field]") && !session.busy) {
      session.clearApproval();
      notice("");
    }
  };
  host.onsubmit = (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target.matches("[data-native-settings]"))
      void session.review(async () => {
        const input = capture();
        return { input, value: await api.review(input) };
      });
    else if (event.target.matches("[data-native-accept]"))
      void session.install((accepted, operationId) => api.install(accepted.input, accepted.value, operationId));
  };
  return {
    reset,
    load(reference: NativeThemeSourceSelection, engine: BuildEngine) {
      reset();
      host.hidden = false;
      source = Object.freeze({ ...reference });
      host.textContent = t("sources.working");
      return session.load(
        () => api.prepare(reference, engine),
        (value) => {
          proposal = value;
          setMessageHtml(host, nativeThemeForm(t, value, reference.root));
          notice("");
        },
      );
    },
  };
}
