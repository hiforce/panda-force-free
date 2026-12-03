import type { AwaitableStore } from "../../shared/async-store.js";
import type { ContentIR, ContentVariant, VariantSource } from "../../shared/publishing/content.js";
import type { VariantDetail, VariantReview, VariantSummary } from "../../shared/publishing/variants.js";
import type { PublicationGuard } from "./content/source-port.js";

interface VariantRecords {
  create(variant: ContentVariant, ir: ContentIR, guard?: PublicationGuard): Omit<VariantDetail, "stale">;
  get(id: string): Omit<VariantDetail, "stale">;
  source(id: string): ContentIR;
  list(documentId: string, projectId?: string): VariantSummary[];
  review(id: string, review: VariantReview, guard?: PublicationGuard): VariantReview;
}

interface FileVariantRecords {
  register(variant: ContentVariant, ir: ContentIR, guard?: PublicationGuard): void;
  reference(id: string): { source: VariantSource; digest: string; review: VariantReview | null } | null;
}

export type VariantStore = AwaitableStore<VariantRecords> & {
  readonly asynchronous?: boolean;
  files: AwaitableStore<FileVariantRecords>;
};
