import { isAbsolute, resolve } from "node:path";

/** Overrides are exact administrator-selected files; a missing explicit path fails instead of creating an empty frame. */
export interface LegacySQLiteSourcePaths {
  projects?: string;
  documents?: string;
  publication?: string;
  skills?: string;
  skillWorkspace?: string;
  gadgets?: string;
  harness?: string;
  cliAuth?: string;
  plugins?: string;
  portableTemplates?: string;
  nativeThemes?: string;
  nativeSlides?: string;
  packageSources?: string;
  nativeThemeSources?: string;
  nativeSlidesSources?: string;
  nativeSamples?: string;
  templatePreviews?: string;
  creation?: string;
  knowledge?: string;
  search?: string;
  embeddings?: string;
  bots?: string;
  administrator?: string;
  password?: string;
  revocations?: string;
  legacyRevocations?: string;
}
export function legacySourceBinding(paths: LegacySQLiteSourcePaths = {}) {
  return (name: keyof LegacySQLiteSourcePaths, fallback: string) => {
    const path = paths[name] ?? fallback;
    if (!isAbsolute(path)) throw Error("invalidMigrationConfiguration");
    return { path: resolve(path), explicit: paths[name] !== undefined };
  };
}

export type LegacySourceBinding = ReturnType<typeof legacySourceBinding>;
