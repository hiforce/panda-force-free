import type { TemplatePreviewJob } from "../../shared/template-previews/contracts.js";
import { createJsonRequester } from "../core/http-json.js";

type TemplatePreviewResult = { job: TemplatePreviewJob | null };
const requestPreview = createJsonRequester({ base: "/api/template-previews", method: "GET", cache: "no-store" });

export const templatePreviewApi = {
  lookup: (key: string, locale: string) =>
    requestPreview<TemplatePreviewResult>("", { query: new URLSearchParams({ key, locale }) }),
  start: (id: string, templateKey: string, locale: string) =>
    requestPreview<TemplatePreviewResult>("", { method: "POST", body: { id, templateKey, locale } }),
  detail: (id: string) => requestPreview<TemplatePreviewResult>("/detail", { query: new URLSearchParams({ id }) }),
  retry: (id: string) => requestPreview<TemplatePreviewResult>("/retry", { method: "POST", body: { id } }),
};
