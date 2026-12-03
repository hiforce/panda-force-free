import type { SelectedElement } from "../core/dom-elements.js";
import type { LocaleDescriptor } from "../../shared/i18n/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";

export type DomLookup = <S extends string>(selector: S, root?: ParentNode | null) => SelectedElement<S>;
export type { Formatters } from "../../shared/i18n/contracts.js";
export interface I18nRuntime {
  readonly t: Translate;
  readonly format: import("../../shared/i18n/contracts.js").Formatters;
  readonly preference: string;
  readonly locale: string;
  readonly direction: string;
  readonly locales: readonly LocaleDescriptor[];
  has(id: string): boolean;
  setPreference(preference: string, options?: { save?: boolean }): Promise<boolean>;
  setLanguages(languages: readonly string[]): Promise<boolean>;
  setTimeZone(timeZone?: string): void;
  subscribe(listener: () => void): () => void;
  registerNamespace(
    owner: string,
    catalogs: { en: Record<string, string>; translations?: Record<string, Record<string, string>> },
  ): Promise<void>;
}
export interface RequestGate {
  next(): number;
  isCurrent(generation: number): boolean;
  readonly current: number;
}
export interface ConfigurationReadiness {
  readonly ready: Promise<void>;
  start(promise: Promise<void>): void;
}
export interface RenderBatch {
  readonly active: boolean;
  begin(): void;
  end(turnId: string): void;
  subscribe(listener: (turnId: string) => void): () => void;
}
export type PreparationStep =
  "interface" | "connection" | "configuration" | "projects" | "sessions" | "models" | "permissions";
export type PreparationStepStatus = "waiting" | "loading" | "ready" | "error";
export interface PreparationSnapshot {
  finished: boolean;
  dismissed: boolean;
  steps: readonly { id: PreparationStep; label: MessageId; status: PreparationStepStatus }[];
}
export interface WorkspacePreparation {
  subscribe(listener: (snapshot: PreparationSnapshot) => void): () => void;
  refresh(): void;
  begin(): void;
  start(step: PreparationStep): void;
  complete(step: PreparationStep): void;
  fail(step: PreparationStep): void;
  track<T>(step: PreparationStep, pending: Promise<T>): Promise<T>;
  registerRetry(step: PreparationStep, callback: () => unknown): void;
  retry(): Promise<PromiseSettledResult<unknown>[]>;
  dispose(): void;
}
export interface AnchoredMenu {
  toggle(trigger: HTMLElement, menu: HTMLElement): void;
  close(restoreFocus?: boolean): void;
  closeFor(container?: Element | null): void;
  dispose(): void;
}
