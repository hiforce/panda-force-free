import { isRecord } from "../../shared/records.js";
import { requestJson } from "../core/http-json.js";
import { readContentAccess } from "../content-access/api.js";
import type {
  AnalyzerPackage,
  SearchHit,
  SearchSettings,
  SearchSourceDefinition,
  SearchAuditView,
  SearchEmbeddingUsage,
  ProjectSearchPolicySummary,
  SearchBuildProgress,
} from "../../shared/search/contracts.js";
export interface SearchCatalog {
  administrator: boolean;
  binding: { source: string; revision: number };
  sources: SearchSourceDefinition[];
  connections: {
    id: string;
    kind: "elasticsearch" | "milvus" | "ollama" | "openai";
    url: string;
    managed: boolean;
    model?: string;
    dimensions?: number;
  }[];
  knowledge: { id: string; vectors: string; embeddings: string }[];
  analyzers: { reference: string; descriptor: AnalyzerPackage }[];
}
export interface SearchStatus {
  projectPolicy?: ProjectSearchPolicySummary | null;
  embedding?: SearchEmbeddingUsage;
  settings: SearchSettings;
  revision: number;
  state: string;
  documentCount: number;
  failure: string | null;
  ready: boolean;
  source: string;
  updatedAt?: number;
  progress?: SearchBuildProgress | null;
  audit?: SearchAuditView;
}
export interface SearchResults {
  hits: SearchHit[];
  nextCursor: string | null;
  state: string;
  failure: string | null;
}
export interface AnalyzerReview {
  digest: string;
  packages: AnalyzerPackage[];
  origin: Record<string, unknown>;
}
export class SearchRequestError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export async function searchRequest<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson("/api/search" + path, {
    method,
    signal,
    body,
    error: (_, result) =>
      new SearchRequestError(isRecord(result) && typeof result.code === "string" ? result.code : "unavailable"),
  });
}
export function bindSearchApi(signal: AbortSignal) {
  return async <T>(path: string, method?: string, body?: unknown) => {
    signal.throwIfAborted();
    return searchRequest<T>(path, method, body, signal);
  };
}

export async function searchProjects(signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
  return (await readContentAccess(signal)).projects;
}
