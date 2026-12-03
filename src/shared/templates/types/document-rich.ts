import type { RichTextNode } from "../../documents/rich-body.js";
import { templateImages, templateImageBody, validateTemplateImageFiles } from "../authoring/images.js";
import type { PortableTemplateTypeAdapter, RichDocumentLayoutTemplate } from "./contracts.js";
import { templateObject, templateText } from "../portable/validation.js";
import { documentTemplateFields, validateDocumentPlaceholders } from "./document-values.js";

/** Data validation is portable; a host registers its strict editor-schema validator before enabling this format. */
export const richDocumentTemplateData: PortableTemplateTypeAdapter = Object.freeze<PortableTemplateTypeAdapter>({
  templateType: "panda.document-template",
  format: "panda.rich-document-layout/v1",
  adapter: { id: "panda.document-editor", api: 1 },
  parse(value, manifest): RichDocumentLayoutTemplate {
    const input = templateObject(value, ["body", "contentSlots", "instructions", "images"]),
      images = templateImages(input.images ?? []);
    validateTemplateImageFiles(images, manifest);
    const body = templateImageBody(input.body, "read", images);
    const { contentSlots, allowed } = documentTemplateFields(input.contentSlots, manifest);
    const visit = (node: RichTextNode) => {
      let text = "";
      const check = () => {
        validateDocumentPlaceholders(text, allowed, "unknownPlaceholder");
        text = "";
      };
      for (const child of node.content || []) {
        if (child.type === "text") text += child.text || "";
        else check();
      }
      check();
      node.content?.forEach(visit);
    };
    visit(body.document);
    return {
      kind: "document",
      syntax: "richtext",
      body,
      images,
      contentSlots,
      instructions: templateText(input.instructions, 64000, true),
    };
  },
});
