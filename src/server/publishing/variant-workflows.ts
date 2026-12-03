import type { ContentIR, ContentVariant, VariantSource } from "../../shared/publishing/content.js";
import type { VariantDetail, VariantReview, VariantSummary } from "../../shared/publishing/variants.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../shared/storage/session.js";
import type { PublicationGuard } from "./content/source-port.js";
import { PublicationError } from "./errors.js";
import { publicationDigest, publicationSummaryDigest, variantContentDigest } from "./variant-content.js";
import { variantSummary } from "../../shared/publishing/variants.js";

export interface VariantRow {
  documentId: string;
  revisionId: string;
  sourceProjectId: string | null;
  payload: string;
  digest: string;
  review: string | null;
  sourceSnapshot: string;
}
export interface FileVariantRow extends VariantRow {
  sourceProjectId: string;
  referenceDigest: string;
}
export interface VariantSummaryRow {
  id: string;
  revisionId: string;
  summary: string;
  summaryDigest: string;
}

type VariantColumns = [
  id: string,
  documentId: string,
  revisionId: string,
  payload: string,
  digest: string,
  createdAt: number,
  sourceSnapshot: string,
  projectId: string | null,
  summary: string,
  summaryDigest: string,
];
type FileVariantColumns = [...VariantColumns, referenceDigest: string];
type StoredVariant = Omit<VariantDetail, "stale">;
type FileReference = { source: VariantSource; digest: string; review: VariantReview | null };
const fullCommit = /^[a-f0-9]{40}$/;

interface VariantRecords {
  insert(values: VariantColumns): StorageValue<unknown>;
  row(id: string): StorageValue<VariantRow | null>;
  summaries(documentId: string, projectId: string | null): StorageValue<VariantSummaryRow[]>;
  setCurrentReview(id: string, digest: string, encode: () => string): StorageValue<boolean>;
  appendReview(id: string, payload: string, reviewedAt: number): StorageValue<unknown>;
}

interface FileVariantRecords {
  insert(values: FileVariantColumns): StorageValue<unknown>;
  row(id: string): StorageValue<FileVariantRow | null>;
}

export function variantStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const prefix = mysql ? "panda_force_" : "";
  const variants = prefix + "publication_variants";
  const reviews = prefix + "publication_reviews";
  const columns =
    "id,documentId,revisionId,payload,digest,createdAt,sourceSnapshot,sourceProjectId,summary,summaryDigest";
  const reference = "documentId,revisionId,sourceProjectId,payload,digest,review,sourceSnapshot";
  const scoped = mysql ? "<=>" : "IS";
  const tie = mysql ? "sequence" : "rowid";
  return {
    insert: `INSERT INTO ${variants}(${columns}) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    insertReference: `INSERT INTO ${variants}(${columns},referenceDigest) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    row: `SELECT ${reference} FROM ${variants} WHERE id=?`,
    fileReference: `SELECT ${reference},referenceDigest FROM ${variants} WHERE id=? AND sourceProjectId IS NOT NULL`,
    list: `SELECT id,revisionId,summary,summaryDigest FROM ${variants} WHERE documentId=? AND sourceProjectId ${scoped} ? ORDER BY createdAt DESC,${tie} DESC LIMIT 100`,
    appendReview: `INSERT INTO ${reviews}(variantId,payload,reviewedAt) VALUES(?,?,?)`,
  };
}

function metadata(variant: ContentVariant, payload: string, digest: string, sourceSnapshot: string): VariantColumns {
  const { documentId, revisionId, projectId } = variant.source;
  const summary = JSON.stringify(variantSummary(variant));
  return [
    variant.id,
    documentId,
    revisionId,
    payload,
    digest,
    variant.createdAt,
    sourceSnapshot,
    projectId ?? null,
    summary,
    publicationSummaryDigest(summary, documentId, revisionId, projectId),
  ];
}

function inlineContent(row: VariantRow | null, id: string) {
  if (!row || row.sourceProjectId !== null) throw new PublicationError("notFound", 404);
  if (publicationDigest(row.payload + "\n" + row.sourceSnapshot) !== row.digest)
    throw new PublicationError("unavailable", 503);
  const variant = JSON.parse(row.payload) as ContentVariant;
  const ir = JSON.parse(row.sourceSnapshot) as ContentIR;
  if (
    variant.id !== id ||
    variant.source.documentId !== row.documentId ||
    variant.source.revisionId !== row.revisionId ||
    (variant.source.projectId ?? null) !== row.sourceProjectId ||
    ir.documentId !== row.documentId ||
    ir.revisionId !== row.revisionId ||
    ir.projectId !== variant.source.projectId ||
    ir.commit !== variant.source.commit ||
    ir.sourceHash !== variant.source.sourceHash ||
    (ir.commit !== undefined && (!ir.projectId || !fullCommit.test(ir.commit)))
  )
    throw new PublicationError("unavailable", 503);
  return { row, variant, ir };
}

function fileBindingDigest(payload: string, location: string, digest: string) {
  return publicationDigest(payload + "\n" + location + "\n" + digest);
}

function fileReference(row: FileVariantRow, id: string): FileReference {
  if (fileBindingDigest(row.payload, row.sourceSnapshot, row.digest) !== row.referenceDigest)
    throw new PublicationError("unavailable", 503);
  const value = JSON.parse(row.payload) as { schema: number; id: string; source: VariantSource };
  const location = JSON.parse(row.sourceSnapshot) as { storage: string; digest: string };
  if (
    value.schema !== 1 ||
    value.id !== id ||
    value.source.documentId !== row.documentId ||
    value.source.revisionId !== row.revisionId ||
    value.source.projectId !== row.sourceProjectId ||
    !value.source.commit ||
    !fullCommit.test(value.source.commit) ||
    location.storage !== "file" ||
    location.digest !== row.digest
  )
    throw new PublicationError("unavailable", 503);
  const review = row.review ? (JSON.parse(row.review) as VariantReview) : null;
  if (review && review.digest !== row.digest) throw new PublicationError("unavailable", 503);
  return { source: value.source, digest: row.digest, review };
}

/** The inline store authenticates its frozen source before returning content or metadata. */
export class VariantWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly creates: StorageSession<M>;
  private readonly reviews: StorageSession<M>;

  constructor(
    mode: M,
    private readonly rows: VariantRecords,
    transactions: { read: StorageTransaction<M>; create: StorageTransaction<M>; review: StorageTransaction<M> },
  ) {
    this.reads = new StorageSession(mode, transactions.read, "variant read");
    this.creates = new StorageSession(mode, transactions.create, "variant creation");
    this.reviews = new StorageSession(mode, transactions.review, "variant review");
  }

  create(variant: ContentVariant, ir: ContentIR, guard: PublicationGuard = () => {}) {
    return this.creates.transaction<StoredVariant>(() =>
      this.creates.step(this.creates.run<void>(guard), () => {
        if (variant.source.projectId !== undefined) throw new PublicationError("invalidInput");
        const payload = JSON.stringify(variant);
        const snapshot = JSON.stringify(ir);
        const values = metadata(variant, payload, publicationDigest(payload + "\n" + snapshot), snapshot);
        return this.creates.step(this.rows.insert(values), () => this.get(variant.id));
      }),
    );
  }

  get(id: string) {
    return this.reads.transaction<StoredVariant>(() =>
      this.reads.step(this.rows.row(id), (stored) => {
        const { row, variant } = inlineContent(stored, id);
        return { variant, digest: row.digest, review: row.review ? (JSON.parse(row.review) as VariantReview) : null };
      }),
    );
  }

  source(id: string) {
    return this.reads.transaction<ContentIR>(() =>
      this.reads.step(this.rows.row(id), (stored) => inlineContent(stored, id).ir),
    );
  }

  list(documentId: string, projectId?: string) {
    return this.reads.transaction<VariantSummary[]>(() =>
      this.reads.step(this.rows.summaries(documentId, projectId ?? null), (rows) =>
        rows.map((row) => {
          if (
            typeof row.summary !== "string" ||
            publicationSummaryDigest(row.summary, documentId, row.revisionId, projectId) !== row.summaryDigest
          )
            throw new PublicationError("unavailable", 503);
          const summary = JSON.parse(row.summary) as VariantSummary;
          if (summary.id !== row.id || summary.revisionId !== row.revisionId)
            throw new PublicationError("unavailable", 503);
          return summary;
        }),
      ),
    );
  }

  review(id: string, review: VariantReview, guard: PublicationGuard = () => {}) {
    return this.reviews.transaction<VariantReview>(() =>
      this.reviews.step(this.reviews.run<void>(guard), () => {
        let payload: string | undefined;
        const encode = () => (payload ??= JSON.stringify(review));
        return this.reviews.step(this.rows.setCurrentReview(id, review.digest, encode), (updated) => {
          if (!updated) throw new PublicationError("staleVariant", 409);
          return this.reviews.step(this.rows.appendReview(id, encode(), review.reviewedAt), () => review);
        });
      }),
    );
  }
}

/** File variants store a project-bound reference rather than the immutable body in SQL. */
export class FileVariantWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;

  constructor(
    mode: M,
    private readonly rows: FileVariantRecords,
    transactions: { read: StorageTransaction<M>; write: StorageTransaction<M> },
  ) {
    this.reads = new StorageSession(mode, transactions.read, "file variant read");
    this.writes = new StorageSession(mode, transactions.write, "file variant write");
  }

  register(variant: ContentVariant, ir: ContentIR, guard: PublicationGuard = () => {}) {
    return this.writes.transaction<void>(() =>
      this.writes.step(this.writes.run<void>(guard), () => {
        const source = variant.source;
        if (
          !source.projectId ||
          ir.projectId !== source.projectId ||
          ir.commit !== source.commit ||
          !source.commit ||
          !fullCommit.test(source.commit)
        )
          throw new PublicationError("invalidInput");
        const digest = variantContentDigest({ variant, ir });
        const payload = JSON.stringify({ schema: 1, id: variant.id, source });
        const location = JSON.stringify({ storage: "file", digest });
        return this.writes.step(
          this.rows.insert([
            ...metadata(variant, payload, digest, location),
            fileBindingDigest(payload, location, digest),
          ]),
          () => undefined,
        );
      }),
    );
  }

  reference(id: string) {
    return this.reads.transaction<FileReference | null>(() =>
      this.reads.step(this.rows.row(id), (row) => (row ? fileReference(row, id) : null)),
    );
  }
}
