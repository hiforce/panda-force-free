import { SearchError, type AnalyzerPackage, type SearchDocument } from "../../shared/search/contracts.js";

export type IndexBuildProgress = (completed: number, total: number) => void;
export interface SearchAnalyzer {
  descriptor: AnalyzerPackage;
  digest: string;
  tokens(text: string): string[];
}
export interface IndexReference {
  name: string;
  provider: string;
  integrity?: {
    schema: 1;
    format: string;
    digest: string;
    count: number;
    recipe: string;
    pageSize?: number;
    checkpoint?: string;
  };
}
export interface IndexAuditResult {
  count: number;
  checks: string[];
}
export interface SearchCandidate {
  id: string;
  version: string;
  title: string;
  snippet: string;
  score: number;
}
export interface TextIndexProvider {
  readonly id: "local" | "elasticsearch";
  build(
    name: string,
    documents: SearchDocument[],
    analyzer: SearchAnalyzer,
    signal: AbortSignal,
    progress?: IndexBuildProgress,
  ): Promise<IndexReference>;
  query(
    index: IndexReference,
    query: string,
    analyzer: SearchAnalyzer,
    limit: number,
    signal: AbortSignal,
    options?: { match?: "any" },
  ): Promise<SearchCandidate[]>;
  drop(index: IndexReference, signal?: AbortSignal): Promise<void>;
  health(): Promise<boolean>;
  fingerprint(): string;
  canRetire?(fingerprint: string): boolean;
  audit(index: IndexReference, analyzer: SearchAnalyzer, signal: AbortSignal): Promise<IndexAuditResult>;
}

/** A proven physical failure may rebuild derived data; provider outages must never trigger that repair. */
export class IndexIntegrityError extends SearchError {
  constructor(readonly reason: "missing" | "corrupt" | "unverified") {
    super("notReady", 409);
  }
}
