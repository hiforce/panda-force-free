import { requestJson } from "../core/http-json.js";
import { PluginApiError } from "../plugins/api.js";
import type { ChannelTemplateDescriptor } from "../../shared/presentation/templates.js";
import type { TemplateFixturePreview } from "../../shared/plugins/library.js";
import type { PublicationFormat } from "../../shared/publishing/content.js";

export async function styleSample(template: ChannelTemplateDescriptor, format: PublicationFormat) {
  return requestJson<TemplateFixturePreview>("/api/publishing-styles/sample", {
    method: "POST",
    body: { id: template.id, version: template.version, format },
    error: (status, payload) => new PluginApiError(status, payload),
  });
}
