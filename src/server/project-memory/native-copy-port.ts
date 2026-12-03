import type {
  MemoryMaterialFile,
  MemoryMaterialNativeCopy,
  MemoryPackageMaterial,
} from "../../shared/project-memory/materials.js";

export interface NativeCopySource {
  packageId: string;
  material: MemoryPackageMaterial;
  read(file: MemoryMaterialFile): Promise<Buffer>;
  verify(): Promise<void>;
}

/** The destination must revalidate the source at its commit boundary. */
export type MemoryNativeCopyDestination = (
  owner: string,
  project: string,
  source: Omit<NativeCopySource, "packageId"> & { operation: string; identity: string; signal: AbortSignal },
) => Promise<MemoryMaterialNativeCopy>;
