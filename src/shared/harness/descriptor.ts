import { isRecord } from "../records.js";

export const HARNESS_KIND_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export const BUILTIN_HARNESS_KINDS = [
  "codex",
  "grok-build",
  "zcode",
  "antigravity",
  "claude-code",
  "minimax-code",
  "qwen-code",
] as const;

export type BuiltinHarnessKind = (typeof BUILTIN_HARNESS_KINDS)[number];

/** Reviewed Harness provider identifier; validated at the manifest boundary by HARNESS_KIND_PATTERN. */
export type HarnessKind = BuiltinHarnessKind | (string & {});

export const HARNESS_PROTOCOLS = [
  "codex-app-server/model-list",
  "acp/1",
  "zcode-app-server/session-workspace",
] as const;
export type HarnessProtocol = (typeof HARNESS_PROTOCOLS)[number];

export const HARNESS_CONNECTION_SOURCES = ["host", "process", "remote"] as const;
export type HarnessConnectionSource = (typeof HARNESS_CONNECTION_SOURCES)[number];

export const HARNESS_MODEL_CONNECTOR_PROTOCOLS = ["responses", "chat-completions"] as const;
export type HarnessModelConnectorProtocol = (typeof HARNESS_MODEL_CONNECTOR_PROTOCOLS)[number];

export const HARNESS_PERMISSION_MODES = [
  "ask",
  "accept-edits",
  "plan",
  "always-approve",
  "deny-unapproved",
  "full-access",
] as const;
export type HarnessPermissionMode = (typeof HARNESS_PERMISSION_MODES)[number];

export const HARNESS_GLYPHS = [
  "terminal",
  "code",
  "command",
  "compass",
  "sparkles",
  "bot",
  "messageSquare",
  "plug",
] as const;
export type HarnessGlyph = (typeof HARNESS_GLYPHS)[number];

/** Reviewed i18n message keys that a Harness descriptor may reference for permission UI presentation. */
export const HARNESS_PERMISSION_MESSAGE_IDS = [
  "harness.permissionAsk",
  "harness.permissionAskDescription",
  "harness.permissionClaudeEdit",
  "harness.permissionClaudeEditDescription",
  "harness.permissionAcceptEditsDescription",
  "harness.permissionClaudePlan",
  "harness.permissionClaudePlanDescription",
  "harness.permissionAlways",
  "harness.permissionAlwaysDescription",
  "harness.permissionClaudeAuto",
  "harness.permissionClaudeAutoDescription",
  "harness.permissionClaudeDeny",
  "harness.permissionClaudeDenyDescription",
  "harness.permissionClaudeNotOffered",
  "harness.permissionClaudeFullRestricted",
  "common.fullAccess",
  "common.unrestrictedAccessToTheInternetAndAnyFileOnYour",
] as const;
export type HarnessPermissionMessageId = (typeof HARNESS_PERMISSION_MESSAGE_IDS)[number];

export interface HarnessPermissionPresentation {
  /** When true, display all standard permission modes with disabled reasons instead of hiding unoffered modes. */
  readonly showUnavailableModes?: boolean;
  /** Optional reviewed [label, description] message keys per permission mode. */
  readonly modeLabels?: Readonly<
    Partial<Record<HarnessPermissionMode, readonly [HarnessPermissionMessageId, HarnessPermissionMessageId]>>
  >;
  /** Optional reviewed unavailable-reason message keys when showUnavailableModes is true. */
  readonly unavailableReasons?: Readonly<{
    notOffered: HarnessPermissionMessageId;
    fullAccessRestricted: HarnessPermissionMessageId;
  }>;
}

export interface HarnessPresentationMetadata {
  readonly glyph: HarnessGlyph;
  readonly permissions?: HarnessPermissionPresentation;
}

export interface HarnessNativeImageDescriptor {
  readonly tool: string;
  readonly version: string | null;
  readonly orchestratorModel: "runtime-catalog";
  readonly editing: boolean;
  readonly evidence: string;
}

export interface HarnessCreationDescriptor {
  readonly text: boolean;
  readonly applicationTools: boolean;
  readonly imageUnderstanding: boolean;
  readonly nativeImage: HarnessNativeImageDescriptor | null;
  readonly nativeVideo: boolean;
}

/** Single reviewed descriptor unifying Harness identity, protocol, model connector, presentation, and creation scope. */
export interface HarnessProviderDescriptor {
  readonly kind: HarnessKind;
  readonly name: string;
  readonly protocol: HarnessProtocol;
  readonly sources: readonly HarnessConnectionSource[];
  readonly revision: number;
  readonly modelConnectorProtocol?: HarnessModelConnectorProtocol;
  readonly presentation: HarnessPresentationMetadata;
  readonly creation?: HarnessCreationDescriptor;
}

export function isHarnessKind(value: unknown): value is HarnessKind {
  return typeof value === "string" && HARNESS_KIND_PATTERN.test(value);
}

export function isHarnessProtocol(value: unknown): value is HarnessProtocol {
  return typeof value === "string" && (HARNESS_PROTOCOLS as readonly string[]).includes(value);
}

export function isHarnessConnectionSource(value: unknown): value is HarnessConnectionSource {
  return typeof value === "string" && (HARNESS_CONNECTION_SOURCES as readonly string[]).includes(value);
}

export function isHarnessModelConnectorProtocol(value: unknown): value is HarnessModelConnectorProtocol {
  return typeof value === "string" && (HARNESS_MODEL_CONNECTOR_PROTOCOLS as readonly string[]).includes(value);
}

export function isHarnessPermissionMode(value: unknown): value is HarnessPermissionMode {
  return typeof value === "string" && (HARNESS_PERMISSION_MODES as readonly string[]).includes(value);
}

export function isHarnessGlyph(value: unknown): value is HarnessGlyph {
  return typeof value === "string" && (HARNESS_GLYPHS as readonly string[]).includes(value);
}

export function isHarnessPermissionMessageId(value: unknown): value is HarnessPermissionMessageId {
  return typeof value === "string" && (HARNESS_PERMISSION_MESSAGE_IDS as readonly string[]).includes(value);
}

function parsePermissionPresentation(value: unknown): HarnessPermissionPresentation | null {
  if (!isRecord(value)) return null;
  const allowedKeys = new Set(["showUnavailableModes", "modeLabels", "unavailableReasons"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return null;
  const showUnavailableModes = value.showUnavailableModes;
  if (showUnavailableModes !== undefined && typeof showUnavailableModes !== "boolean") return null;

  let modeLabels:
    | Partial<Record<HarnessPermissionMode, readonly [HarnessPermissionMessageId, HarnessPermissionMessageId]>>
    | undefined;
  if (value.modeLabels !== undefined) {
    if (!isRecord(value.modeLabels)) return null;
    modeLabels = {};
    for (const [mode, pair] of Object.entries(value.modeLabels)) {
      if (
        !isHarnessPermissionMode(mode) ||
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !isHarnessPermissionMessageId(pair[0]) ||
        !isHarnessPermissionMessageId(pair[1])
      )
        return null;
      modeLabels[mode] = [pair[0], pair[1]];
    }
  }

  let unavailableReasons: HarnessPermissionPresentation["unavailableReasons"];
  if (value.unavailableReasons !== undefined) {
    if (
      !isRecord(value.unavailableReasons) ||
      Object.keys(value.unavailableReasons).length !== 2 ||
      !isHarnessPermissionMessageId(value.unavailableReasons.notOffered) ||
      !isHarnessPermissionMessageId(value.unavailableReasons.fullAccessRestricted)
    )
      return null;
    unavailableReasons = {
      notOffered: value.unavailableReasons.notOffered,
      fullAccessRestricted: value.unavailableReasons.fullAccessRestricted,
    };
  }

  return {
    ...(showUnavailableModes !== undefined ? { showUnavailableModes } : {}),
    ...(modeLabels ? { modeLabels } : {}),
    ...(unavailableReasons ? { unavailableReasons } : {}),
  };
}

function parsePresentation(value: unknown): HarnessPresentationMetadata | null {
  if (value === undefined) return { glyph: "plug" };
  if (!isRecord(value)) return null;
  const allowedKeys = new Set(["glyph", "permissions"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return null;
  if (!isHarnessGlyph(value.glyph)) return null;
  const permissions = value.permissions === undefined ? undefined : parsePermissionPresentation(value.permissions);
  if (value.permissions !== undefined && !permissions) return null;
  return {
    glyph: value.glyph,
    ...(permissions ? { permissions } : {}),
  };
}

function parseNativeImage(value: unknown): HarnessNativeImageDescriptor | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const allowedKeys = new Set(["tool", "version", "orchestratorModel", "editing", "evidence"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return undefined;
  if (
    typeof value.tool !== "string" ||
    !value.tool.trim() ||
    (value.version !== null && (typeof value.version !== "string" || !value.version.trim())) ||
    value.orchestratorModel !== "runtime-catalog" ||
    typeof value.editing !== "boolean" ||
    typeof value.evidence !== "string" ||
    !value.evidence.trim()
  )
    return undefined;
  return {
    tool: value.tool,
    version: value.version,
    orchestratorModel: "runtime-catalog",
    editing: value.editing,
    evidence: value.evidence,
  };
}

function parseCreation(value: unknown): HarnessCreationDescriptor | null {
  if (!isRecord(value)) return null;
  const allowedKeys = new Set(["text", "applicationTools", "imageUnderstanding", "nativeImage", "nativeVideo"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return null;
  const nativeImage = parseNativeImage(value.nativeImage);
  if (
    typeof value.text !== "boolean" ||
    typeof value.applicationTools !== "boolean" ||
    typeof value.imageUnderstanding !== "boolean" ||
    nativeImage === undefined ||
    typeof value.nativeVideo !== "boolean"
  )
    return null;
  return {
    text: value.text,
    applicationTools: value.applicationTools,
    imageUnderstanding: value.imageUnderstanding,
    nativeImage,
    nativeVideo: value.nativeVideo,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Validate a system plugin manifest into a frozen HarnessProviderDescriptor, failing closed on invalid fields. */
export function parseHarnessProviderDescriptor(definition: {
  typeId: string;
  adapterId: string;
  revision: number;
  data: Readonly<Record<string, unknown>>;
}): HarnessProviderDescriptor | null {
  const { typeId, adapterId, revision, data } = definition;
  if (
    !isHarnessKind(typeId) ||
    adapterId !== typeId ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !isRecord(data)
  )
    return null;
  const allowedDataKeys = new Set([
    "name",
    "protocol",
    "sources",
    "modelConnectorProtocol",
    "presentation",
    "creation",
  ]);
  if (Object.keys(data).some((key) => !allowedDataKeys.has(key))) return null;
  const { name, protocol, sources, modelConnectorProtocol } = data;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    !isHarnessProtocol(protocol) ||
    (modelConnectorProtocol !== undefined && !isHarnessModelConnectorProtocol(modelConnectorProtocol)) ||
    !Array.isArray(sources) ||
    !sources.length ||
    sources.some((item) => !isHarnessConnectionSource(item)) ||
    new Set(sources).size !== sources.length
  )
    return null;
  const presentation = parsePresentation(data.presentation);
  if (!presentation) return null;
  const creation = data.creation === undefined ? undefined : parseCreation(data.creation);
  if (data.creation !== undefined && !creation) return null;
  return deepFreeze({
    kind: typeId,
    name,
    protocol,
    sources: [...(sources as HarnessConnectionSource[])],
    revision,
    ...(modelConnectorProtocol ? { modelConnectorProtocol } : {}),
    presentation,
    ...(creation ? { creation } : {}),
  });
}
