import type { TemplateSourceCandidate } from "../../shared/templates/sources/contracts.js";

export interface CandidateImportHosts {
  portable: HTMLElement;
  native: HTMLElement;
  office: HTMLElement;
}

export interface CandidateImportSource {
  id: string;
  sha256: string;
}

export interface CandidateImports {
  reset(): void;
  choose(source: CandidateImportSource, candidate: TemplateSourceCandidate): Promise<void>;
}

export type MountCandidateImports = (hosts: CandidateImportHosts) => CandidateImports;

export interface SourceImportModal {
  readonly element: HTMLDialogElement;
  show(options: { returnFocus: HTMLElement | null }): void;
  close(): void;
  restoreFocus(options: { preventScroll: boolean }): void;
  interceptCancel(dismiss: () => void): void;
}
