import { CREATIVE_ASSET_LIMITS } from "../creative/assets.js";
import { SKILL_BUNDLE_BYTES } from "../skills/contracts.js";
import { PORTABLE_TEMPLATE_JSON_BYTES } from "../templates/portable/bundle.js";
import { CliError, type CliCapability } from "./contracts.js";

export const CLI_TRANSFER_METADATA_BYTES = 64 * 1024;
export const CLI_UPLOADS = {
  asset: { capability: "assets:write", maxBytes: CREATIVE_ASSET_LIMITS.sourceBytes, scoped: true },
  "skill-review": { capability: "skills:review", maxBytes: SKILL_BUNDLE_BYTES, scoped: false },
  "skill-install": { capability: "skills:write", maxBytes: SKILL_BUNDLE_BYTES, scoped: false },
  "template-review": { capability: "templates:review", maxBytes: PORTABLE_TEMPLATE_JSON_BYTES, scoped: false },
  "template-install": { capability: "templates:write", maxBytes: PORTABLE_TEMPLATE_JSON_BYTES, scoped: false },
} as const satisfies Record<string, { capability: CliCapability; maxBytes: number; scoped: boolean }>;

export type CliUploadKind = keyof typeof CLI_UPLOADS;
export function cliUploadKind(value: unknown): CliUploadKind {
  if (typeof value !== "string" || !Object.hasOwn(CLI_UPLOADS, value)) throw new CliError("invalidInput");
  return value as CliUploadKind;
}

export const CLI_EXPORTS = {
  skill: { capability: "skills:read", maxBytes: SKILL_BUNDLE_BYTES },
  template: { capability: "templates:read", maxBytes: PORTABLE_TEMPLATE_JSON_BYTES },
} as const satisfies Record<string, { capability: CliCapability; maxBytes: number }>;
export type CliExportKind = keyof typeof CLI_EXPORTS;
export function cliExportKind(value: unknown): CliExportKind | undefined {
  return typeof value === "string" && Object.hasOwn(CLI_EXPORTS, value) ? (value as CliExportKind) : undefined;
}

export const cliUploadCommands = {
  "assets upload": "asset",
  "sources ingest": "asset",
  "skills review": "skill-review",
  "skills install": "skill-install",
  "skills update": "skill-install",
  "templates review": "template-review",
  "templates install": "template-install",
} as const satisfies Record<string, CliUploadKind>;

export type CliUploadCommand = keyof typeof cliUploadCommands;
