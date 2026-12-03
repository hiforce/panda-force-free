import type { Translate } from "../../shared/i18n/messages.js";
import type { TemplateSourceCandidate, TemplateSourceKind } from "../../shared/templates/sources/contracts.js";
import { createTemplateImportReview } from "./import-review.js";
import { inspectSourceTemplates } from "./source-import.js";
import { createNativeThemeImport } from "./native-theme-import.js";
import { createNativeSlidesImport } from "./native-slides-import.js";
import { PluginApiError } from "../plugins/api.js";
import { SourceApiError } from "../source-import/api.js";
import type { CandidateImportHosts, CandidateImports, CandidateImportSource } from "../contracts/source-import.js";
import type { NativeSlidesSelection } from "../../shared/slides/registry.js";

/** Install the template formats supported by the source review dialog. */
export function createCandidateImports(
  t: Translate,
  hosts: CandidateImportHosts,
  changed: () => void,
): CandidateImports {
  const target = hosts.portable;
  const portable = createTemplateImportReview(t, target, changed);
  const native = createNativeThemeImport(t, hosts.native, changed);
  const office = createNativeSlidesImport(t, hosts.office, changed);
  const handlers: Partial<
    Record<TemplateSourceKind, (source: CandidateImportSource, candidate: TemplateSourceCandidate) => Promise<void>>
  > = {
    "portable-library": (source, candidate) => {
      target.hidden = false;
      return portable.load(() => inspectSourceTemplates(t, { ...source, root: candidate.root }));
    },
    "hexo-theme": (source, candidate) => native.load({ ...source, root: candidate.root }, "hexo"),
    "docusaurus-theme": (source, candidate) => native.load({ ...source, root: candidate.root }, "docusaurus"),
    "powerpoint-template": loadOffice,
    "powerpoint-bundle": loadOffice,
  };
  function loadOffice(source: CandidateImportSource, candidate: TemplateSourceCandidate) {
    const location = candidate.location;
    if (!location || (candidate.kind === "powerpoint-bundle" && location.kind !== "directory"))
      return Promise.reject(new PluginApiError(400, { messageId: "templates.officeInvalidPackage" }));
    const selection: NativeSlidesSelection =
      location.kind === "directory" ? { kind: "bundle", root: location.path } : location;
    return office.load({ ...source, selection });
  }
  function reset() {
    portable.reset();
    native.reset();
    office.reset();
    target.hidden = true;
  }
  return {
    reset,
    async choose(source: CandidateImportSource, candidate: TemplateSourceCandidate) {
      reset();
      try {
        await handlers[candidate.kind]?.(source, candidate);
      } catch (error) {
        if (error instanceof PluginApiError) throw new SourceApiError(error.status, error.payload);
        throw error;
      }
    },
  };
}
