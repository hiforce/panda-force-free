import type { MemoryMaterialHit } from "../../shared/project-memory/materials.js";

type ImageRegion = Omit<Extract<MemoryMaterialHit["location"], { kind: "image" }>, "kind">;

/** An unsupported document has no projection; a transient failure is retried by the durable work queue. */
export interface MemoryMaterialText {
  readonly imageRevision: number;
  supportsImage(name: string): boolean;
  language(): Promise<string | undefined>;
  readImage(bytes: Buffer, language: string, locale?: string): Promise<Array<{ text: string; region: ImageRegion }>>;
  readDocument(name: string, bytes: Uint8Array): Promise<{ text: string; offsets: number[] } | undefined>;
  close(): Promise<void>;
}
