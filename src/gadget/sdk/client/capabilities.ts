import type { Translate } from "../../../shared/i18n/messages.js";

export interface GadgetPresentation {
  locale: string;
  t: Translate;
}

export interface GadgetView {
  update(presentation: GadgetPresentation): void;
  dispose(): void;
}

export type ComposerTools = GadgetView & { select(value: unknown): Promise<void> };
export interface ComposerToolsMount {
  mount(root: HTMLElement, presentation: GadgetPresentation): ComposerTools;
}
type ComposerToolsLoad = ComposerToolsMount | { error: unknown; retryable: boolean };

/** Host capabilities for compiled components. Extension frames only receive the public data and action bridge. */
export interface ComposerCapability {
  open(): {
    identity: string;
    project: string;
    projectTitle(): string | undefined;
    draft(): { prompt: string; pending: boolean; hasSkills: boolean };
    savePrompt(prompt: string): void;
    startTask(prompt: string): void;
    loadTools(): Promise<ComposerToolsLoad>;
  };
}

export interface CreationActivityCapability {
  mount(root: HTMLElement, t: Translate, limit: number): Pick<GadgetView, "dispose"> & { update(): void };
}
