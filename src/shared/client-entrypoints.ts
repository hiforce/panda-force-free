export const CLIENT_SHARED_RUNTIMES = {
  "i18n/index.js": "i18n.js",
  "core/http-client.ts": "http-client.js",
} as const;

/** One inventory for compilation, dependency checks and CDN validation. */
export const CLIENT_ENTRYPOINTS = {
  ...CLIENT_SHARED_RUNTIMES,
  "auth/auth-bootstrap.ts": "auth-bootstrap.js",
  "startup/panda-brand.js": "panda-brand.js",
  "conversation-presentation/math-runtime.ts": "conversation-math.bundle.js",
  "composition/workbench-documents.ts": "workbench-documents.bundle.js",
  "composition/app.js": "app.bundle.js",
  "file-preview/controller.ts": "file-preview.bundle.js",
  "workspace-tools/terminal-runtime.js": "terminal-runtime.bundle.js",
  "bots/runtime.ts": "bots.bundle.js",
  "settings-pages/runtime.ts": "settings-pages.bundle.js",
  "database/maintenance.ts": "database-maintenance.bundle.js",
  "knowledge/runtime.ts": "knowledge.bundle.js",
  "creative/assets-panel.ts": "creative-assets.bundle.js",
  "composition/content-workspace-runtime.ts": "content-workspace.bundle.js",
  "templates/details-runtime.ts": "template-details.bundle.js",
  "templates/settings-runtime.ts": "template-settings.bundle.js",
  "templates/authoring-runtime.ts": "writing-skill.bundle.js",
  "creation/controller.ts": "document-creation.bundle.js",
  "creation/composer/document.ts": "gadget-document.bundle.js",
  "documents/code-block/reader-runtime.ts": "document-code-runtime.bundle.js",
  "documents/rich-runtime.ts": "document-rich-runtime.bundle.js",
} as const;

const clientSourcesByBundle = new Map(
  Object.entries(CLIENT_ENTRYPOINTS).map(([source, output]) => ["/" + output, "client/" + source]),
);

export const CLIENT_BUNDLES = [...clientSourcesByBundle.keys()];

export function clientSourceForBundle(specifier: string): string | undefined {
  return clientSourcesByBundle.get(specifier.replace(/\?retry=[0-9]+$/, ""));
}
