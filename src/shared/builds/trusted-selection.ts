import type { BuildCodeTheme, TrustedBuildThemeSnapshot } from "../build-protocol/theme.js";
import { BuildThemeError } from "./theme-errors.js";

/** Only validated build inputs may supply an executable export. The retained payload stays intact. */
export function trustedThemeExport(snapshot: TrustedBuildThemeSnapshot): Readonly<BuildCodeTheme> {
  const theme = snapshot.bundle.manifest.siteThemes.find((item) => item.id === snapshot.exportId);
  if (!theme || theme.kind === "profile" || theme.engine !== snapshot.engine) throw new BuildThemeError("invalidTheme");
  return theme;
}
