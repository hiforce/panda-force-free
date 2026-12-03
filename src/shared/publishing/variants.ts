import type { ContentVariant } from "./content.js";

export interface VariantReview {
  digest: string;
  reviewer: string;
  reviewedAt: number;
  acceptedIssues: string[];
}
export interface VariantDetail {
  variant: ContentVariant;
  digest: string;
  stale: boolean;
  review: VariantReview | null;
}
export interface VariantSummary {
  id: string;
  revisionId: string;
  format: ContentVariant["format"];
  templateId: string;
  templateVersion?: string;
  title: string;
  createdAt: number;
}
export type VariantExport = "html" | "text" | "bundle";

/** History does not need a channel body, HTML preview or complete canonical source snapshot. */
export function variantSummary(variant: ContentVariant): VariantSummary {
  return {
    id: variant.id,
    revisionId: variant.source.revisionId,
    format: variant.format,
    templateId: variant.templateId,
    templateVersion: variant.templateVersion,
    title: variant.title,
    createdAt: variant.createdAt,
  };
}
