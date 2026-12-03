import type { Translate } from "../../shared/i18n/messages.js";
import { LazyDocumentCreationPanel } from "../creation/lazy-panel.js";
import { creativeAssetsApi } from "../creative/assets-api.js";
import { LazyCreativeAssetsPanel } from "../creative/assets-lazy.js";
import { CreativeCovers } from "../creative/covers.js";
import type { ContentProject } from "../contracts/content-project.js";
import { projectCreationBody } from "../creative/project-view.js";
import { projectOverviewHeading, updateProjectHeading } from "../ui/project-overview.js";
import type { AuthoringIntegrations } from "../documents/authoring/integrations.js";
import { KnowledgePanel, KnowledgeRecordView } from "../knowledge/lazy.js";
import { PluginApiError } from "../plugins/api.js";
import { managedTemplatesApi } from "../templates/api.js";
import { portableTemplatesApi } from "../templates/portable-api.js";
import { portableTemplatePreview } from "../templates/portable-preview.js";
import { templatePreviewImages } from "../templates/preview-images.js";

export function createDocumentAuthoringIntegrations(
  t: Translate,
  identity: string,
  project: (id: string) => ContentProject | undefined,
): AuthoringIntegrations {
  return {
    projectFrame: (id) => ({
      heading: projectOverviewHeading(t, id, project(id), "", "documents"),
      body: (actions, content) => projectCreationBody(t, id, "document", actions, content),
    }),
    updateProjectHeading,
    assets: {
      list: creativeAssetsApi.list,
      capabilities: creativeAssetsApi.capabilities,
      cover: creativeAssetsApi.cover,
      reader: new LazyCreativeAssetsPanel(t, "authoringFileDialog", identity),
      covers: new CreativeCovers(t),
    },
    inlineAsset: new LazyCreativeAssetsPanel(t, "personalCreationAssetActions", identity),
    creation: new LazyDocumentCreationPanel(t, identity),
    knowledge: new KnowledgePanel(t, identity),
    knowledgeRecord: (dismissed) => new KnowledgeRecordView(t, dismissed),
    templates: {
      list(search, cursor, signal) {
        return managedTemplatesApi.list(
          new URLSearchParams({
            registry: "portable",
            type: "panda.document-template",
            state: "enabled",
            search,
            limit: "30",
            ...(cursor ? { cursor } : {}),
          }),
          signal,
        );
      },
      async preview(reference, signal) {
        const query = new URLSearchParams(reference);
        const { manifest, model } = await portableTemplatesApi.preview(query, signal);
        if (model.kind !== "document") throw new PluginApiError(400, { messageId: "templates.unsupportedAuthoring" });
        return {
          manifest,
          model,
          async preparePreview() {
            const images = await templatePreviewImages(model, query, signal);
            return (host) => portableTemplatePreview(host, model, t, images);
          },
        };
      },
      errorPayload: (error) => (error instanceof PluginApiError ? error.payload : null),
    },
  };
}
