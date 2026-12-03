import type { MemoryMaterialFile, MemoryMaterialKind } from "../../shared/project-memory/materials.js";

export interface MemoryMaterialPreviewSource {
  identity: readonly string[];
  kind: MemoryMaterialKind;
  file: MemoryMaterialFile;
  read(): Promise<Uint8Array>;
  verify(): Promise<unknown>;
}

export interface MemoryMaterialPageReader {
  readPage(
    source: MemoryMaterialPreviewSource,
    page: number,
    kind: "page" | "slide",
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array }>;
}
