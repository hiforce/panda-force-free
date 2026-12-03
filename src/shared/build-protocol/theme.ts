import type { BuildEngine } from "./engines.js";

/** Only metadata is public. Workers receive bundle bytes through their own verified snapshot transport. */
export interface SiteThemeProfile {
  layout: "reader" | "journal" | "handbook" | "reference";
  font: "sans" | "serif";
  accent: string;
  width: number;
  density: "comfortable" | "compact";
}

export interface ProfilePackageIdentity {
  id: string;
  version: string;
  digest: string;
}

export interface DeclarativeBuildThemeSnapshot {
  schema: 1;
  id: string;
  version: string;
  engine: BuildEngine;
  profile: SiteThemeProfile;
  package?: ProfilePackageIdentity;
  sha256: string;
}

export interface TrustedBuildThemeMetadata {
  schema: 2;
  id: string;
  version: string;
  engine: BuildEngine;
  package: ProfilePackageIdentity;
  exportId: string;
  sha256: string;
}

export type BuildThemeMetadata = DeclarativeBuildThemeSnapshot | TrustedBuildThemeMetadata;

export const THEME_PROTOCOL = "site-themes/v1";
export const PROFILE_THEME_PROTOCOL = "profile-theme-packages/v1";
export const TRUSTED_THEME_PROTOCOL = "trusted-themes/v1";

/** The build wire format reads only execution fields from the package's retained payload. */
export interface BuildCodeTheme {
  kind?: never;
  id: string;
  engine: BuildEngine;
  root: string;
  entry?: string;
  dependencies?: Record<string, string>;
}
type BuildThemeExport = BuildCodeTheme | { kind: "profile"; id: string; engine: BuildEngine };

export interface BuildThemeBundle {
  manifest: { siteThemes: readonly BuildThemeExport[] };
  files: readonly { path: string; data: string; sha256: string }[];
}

export interface TrustedBuildThemeSnapshot<
  Bundle extends BuildThemeBundle = BuildThemeBundle,
> extends TrustedBuildThemeMetadata {
  bundle: Bundle;
}

/** Runtime roots supply the installed package codec for legacy schema 2 input. */
export type NormalizeTrustedBuildTheme = (value: unknown, engine: BuildEngine) => TrustedBuildThemeSnapshot;
export interface TrustedBuildThemeCodec {
  normalize: NormalizeTrustedBuildTheme;
  verify(value: unknown, engine: BuildEngine): Promise<TrustedBuildThemeSnapshot>;
}
