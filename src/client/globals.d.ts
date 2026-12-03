declare const PANDA_LOCALE_VERSION: string;
declare module "*/app.bundle.js";
declare module "*/terminal-runtime.bundle.js" {
  export const Terminal: typeof import("@xterm/xterm").Terminal;
  export const FitAddon: typeof import("@xterm/addon-fit").FitAddon;
}
declare module "*/file-preview.bundle.js" {
  export function createFilePreview(
    options?: import("./contracts/file-preview.js").FilePreviewOptions,
  ): import("./contracts/file-preview.js").FilePreviewPort;
}
declare module "*/document-rich-runtime.bundle.js" {
  export const createRichDocumentEditor: typeof import("./documents/rich-runtime.js").createRichDocumentEditor;
}
declare module "*/document-rich-runtime.bundle.js?retry=1" {
  export const createRichDocumentEditor: typeof import("./documents/rich-runtime.js").createRichDocumentEditor;
}
declare module "*/document-code-runtime.bundle.js" {
  export const createCodeReader: typeof import("./documents/code-block/reader-runtime.js").createCodeReader;
}
declare module "*/document-code-runtime.bundle.js?retry=1" {
  export const createCodeReader: typeof import("./documents/code-block/reader-runtime.js").createCodeReader;
}
declare module "*/document-creation.bundle.js" {
  export const DocumentCreationPanel: typeof import("./creation/controller.js").DocumentCreationPanel;
}
declare module "*/document-creation.bundle.js?retry=1" {
  export const DocumentCreationPanel: typeof import("./creation/controller.js").DocumentCreationPanel;
}
declare module "*/template-settings.bundle.js" {
  export const prepareWritingEditor: typeof import("./documents/rich-loader.js").warmRichEditor;
  export const createTemplateCommands: typeof import("./templates/commands.js").createTemplateCommands;
  export const previewSkill: typeof import("./templates/skill-preview.js").previewSkill;
  export const previewPortable: typeof import("./templates/portable-preview.js").portableTemplatePreview;
}
declare module "*/template-settings.bundle.js?retry=1" {
  export const prepareWritingEditor: typeof import("./documents/rich-loader.js").warmRichEditor;
  export const createTemplateCommands: typeof import("./templates/commands.js").createTemplateCommands;
  export const previewSkill: typeof import("./templates/skill-preview.js").previewSkill;
  export const previewPortable: typeof import("./templates/portable-preview.js").portableTemplatePreview;
}

declare module "*/writing-skill.bundle.js" {
  export const createTemplateAuthoring: typeof import("./templates/authoring/controller.js").createTemplateAuthoring;
  export const prepareWritingEditor: typeof import("./documents/rich-loader.js").warmRichEditor;
}
declare module "*/writing-skill.bundle.js?retry=1" {
  export const createTemplateAuthoring: typeof import("./templates/authoring/controller.js").createTemplateAuthoring;
  export const prepareWritingEditor: typeof import("./documents/rich-loader.js").warmRichEditor;
}

declare module "*/template-details.bundle.js" {
  export const templateDetailAdapters: typeof import("./templates/detail-adapters.js").templateDetailAdapters;
  export const createTemplateVersions: typeof import("./templates/versions.js").createTemplateVersions;
  export const createTemplateScreenshotPanel: typeof import("./template-previews/panel.js").createTemplateScreenshotPanel;
  export const templatePreviewSupported: typeof import("./template-previews/builtins.js").templatePreviewSupported;
}
declare module "*/template-details.bundle.js?retry=1" {
  export const templateDetailAdapters: typeof import("./templates/detail-adapters.js").templateDetailAdapters;
  export const createTemplateVersions: typeof import("./templates/versions.js").createTemplateVersions;
  export const createTemplateScreenshotPanel: typeof import("./template-previews/panel.js").createTemplateScreenshotPanel;
  export const templatePreviewSupported: typeof import("./template-previews/builtins.js").templatePreviewSupported;
}

declare module "*/knowledge.bundle.js" {
  export const KnowledgePanel: typeof import("./knowledge/controller.js").KnowledgePanel;
  export const KnowledgeRecordView: typeof import("./knowledge/record.js").KnowledgeRecordView;
}
declare module "*/knowledge.bundle.js?retry=1" {
  export const KnowledgePanel: typeof import("./knowledge/controller.js").KnowledgePanel;
  export const KnowledgeRecordView: typeof import("./knowledge/record.js").KnowledgeRecordView;
}
declare module "*/creative-assets.bundle.js" {
  export const CreativeAssetsPanel: typeof import("./creative/assets-panel.js").CreativeAssetsPanel;
}
declare module "*/creative-assets.bundle.js?retry=1" {
  export const CreativeAssetsPanel: typeof import("./creative/assets-panel.js").CreativeAssetsPanel;
}

declare module "*/gadget-document.bundle.js" {
  export const createDocumentComposer: typeof import("./creation/composer/document.js").createDocumentComposer;
}
declare module "*/gadget-document.bundle.js?retry=1" {
  export const createDocumentComposer: typeof import("./creation/composer/document.js").createDocumentComposer;
}
declare module "*/gadget-document.bundle.js?retry=2" {
  export const createDocumentComposer: typeof import("./creation/composer/document.js").createDocumentComposer;
}
declare module "*/gadget-document.bundle.js?retry=3" {
  export const createDocumentComposer: typeof import("./creation/composer/document.js").createDocumentComposer;
}

declare var __renderAssistantMarkdown: typeof import("./conversation-presentation/markdown.js").renderAssistantMarkdown;

declare var __pandaForceTest: boolean | undefined;
declare var __pandaForceCheckAuth:
  ReturnType<typeof import("./auth/session.js").installPandaForceSession>["check"] | undefined;

declare var __pandaForceIdentityKey: string | undefined;
declare var __pandaForceIdentity: NonNullable<import("./auth/status.js").BrowserAuthStatus["identity"]> | undefined;
declare var __pandaForceI18n: ReturnType<typeof import("./i18n/browser-runtime.js").getBrowserI18n> | undefined;
declare var __pandaForceStartupReads: import("./startup/reads.js").StartupReads | undefined;
declare var __pandaForceWorkspacePreparation:
  ReturnType<typeof import("./startup/workspace-preparation.js").createWorkspacePreparation> | undefined;
