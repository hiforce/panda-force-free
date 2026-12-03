import {
  TEMPLATE_LIBRARY_LIMITS,
  type TemplateDefinition,
  type TemplateRelease,
} from "../../../shared/plugins/library.js";
import { PluginApiError } from "../api.js";

/** Archive decoding is independent of dialog readiness and keeps the selected File's immutable content. */
export async function readTemplateLibraryArchive(file: File): Promise<TemplateDefinition> {
  if (file.size > TEMPLATE_LIBRARY_LIMITS.jsonBytes)
    throw new PluginApiError(413, { messageId: "plugins.packageTooLarge" });
  let value: unknown;
  try {
    value = JSON.parse(await file.text());
  } catch {
    throw new PluginApiError(400, { messageId: "plugins.invalidLibraryDraft" });
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new PluginApiError(400, { messageId: "plugins.invalidLibraryDraft" });
  const raw = value as Record<string, unknown>,
    definition = (raw.definition || (raw.package && raw.archive && raw.fixtures && raw)) as
      TemplateDefinition | undefined;
  if (!definition) throw new PluginApiError(400, { messageId: "plugins.invalidLibraryDraft" });
  return definition;
}

export function downloadTemplateLibraryArchive(definition: TemplateDefinition, release: TemplateRelease | null) {
  const archive = {
    schema: 1,
    definition,
    ...(release
      ? {
          release: {
            id: release.id,
            version: release.version,
            digest: release.digest,
            publishedAt: release.publishedAt,
          },
          verification: release.validation,
        }
      : {}),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(archive, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${definition.package.manifest.id}-${definition.package.manifest.version}.template.json`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
