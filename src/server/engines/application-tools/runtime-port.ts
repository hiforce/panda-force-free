import type { HarnessCreationCapabilities } from "../../../shared/creation/media-executors.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../../shared/harness/contracts.js";
import type { ApplicationToolEngine } from "../../../shared/engine/application-tools.js";

export interface ApplicationRuntimeSelection {
  runtimeId?: string;
  model?: string;
  effort?: string;
}
export type ApplicationRuntimePurpose = "bots" | "bot-chat" | "creation" | "knowledge" | "editorial" | "project-memory";
export type ApplicationRuntimeScope = "bots" | "creation" | "project-memory";
export type ApplicationCatalogScope = boolean | ApplicationRuntimeScope;

export type ApplicationImageProvider = "zcode" | "grok-build" | "antigravity";

/** Only a provider-confirmed refusal with no accepted generation may trigger automatic replay. */
export class ImageCapacityRejected extends Error {}

export interface ApplicationImageRenderer {
  readonly provider: ApplicationImageProvider;
  readonly maxReferences: number;
  readonly maxReferenceBytes: number;
  version?(model?: string): Promise<string>;
  render(
    prompt: string,
    references: readonly { bytes: Uint8Array; mime: string }[],
    signal: AbortSignal,
    model?: string,
  ): Promise<{ bytes: Buffer; invocationId?: string }>;
}

/** Domains select installed execution identities, never executable commands or provider endpoints. */
export interface ApplicationRuntimePort {
  catalog(owner: string, scope?: ApplicationCatalogScope): Promise<HarnessCatalog>;
  discover(owner: string, runtimeId: string, scope?: ApplicationCatalogScope): Promise<HarnessRuntimeView>;
  resolve(
    owner: string,
    selection: ApplicationRuntimeSelection,
    scope?: ApplicationRuntimeScope,
  ): Promise<Required<ApplicationRuntimeSelection>>;
  hasCreationImage?(): boolean;
  creationImage?(owner: string, runtimeId: string): Promise<ApplicationImageRenderer | undefined>;
  creationCapabilities?(
    runtime: HarnessRuntimeView,
    probe?: () => Promise<boolean | string>,
    model?: string,
  ): Promise<HarnessCreationCapabilities>;
  engine(
    owner: string,
    selection: ApplicationRuntimeSelection,
    directory: string,
    purpose: ApplicationRuntimePurpose,
    botId?: string,
  ): ApplicationToolEngine;
}
