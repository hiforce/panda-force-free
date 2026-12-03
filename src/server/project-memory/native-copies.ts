import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryArchiveImport } from "../../shared/project-memory/archive.js";
import type { MemoryMaterialNativeCopy, MemoryPackageMaterial } from "../../shared/project-memory/materials.js";
import type { MemoryNativeCopyDestination, NativeCopySource } from "./native-copy-port.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { decode, save } from "./storage/values.js";
import { digest, namespace } from "./records.js";

const copyKind = "project-memory-native-copy";
const sourceIdentity = (material: MemoryPackageMaterial) =>
  digest([
    material.kind,
    material.id,
    material.version,
    material.title,
    material.locale ?? "en",
    material.files.map(({ name, digest, size }) => [name, digest, size]),
    material.document?.images.map(({ source, digest }) => [source, digest]),
  ]);
const copyKey = (bucket: string, id: string) => "memory-native-copy:" + digest([bucket, id]);

export function memoryCopyOperationId(bucket: string, identity: string) {
  const hash = digest([copyKind, bucket, identity]);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export class MemoryNativeCopies {
  constructor(
    private readonly metadata: RecordStore,
    private readonly destination: MemoryNativeCopyDestination,
  ) {}

  async include(owner: string, project: string, imports: MemoryArchiveImport[]) {
    if (!imports.some((item) => !item.withdrawn && item.materials?.length)) return imports;
    const bucket = namespace(owner, project);
    const rows = await this.metadata.list(copyKind, bucket);
    const byKey = new Map(rows.map((row) => [row.id, decode<{ copy: MemoryMaterialNativeCopy }>(row)!.copy]));
    return imports.map((item) => {
      if (item.withdrawn || !item.materials?.length) return item;
      const copies = Object.fromEntries(
        item.materials.flatMap((material) => {
          const copy = byKey.get(copyKey(bucket, sourceIdentity(material)));
          return copy ? [[material.id, copy] as const] : [];
        }),
      );
      return { ...item, copies };
    });
  }

  async copy(
    owner: string,
    project: string,
    source: NativeCopySource,
    signal: AbortSignal,
  ): Promise<MemoryMaterialNativeCopy> {
    const { material, packageId } = source;
    const bucket = namespace(owner, project);
    const identity = sourceIdentity(material);
    const key = copyKey(bucket, identity);
    const verify = async () => {
      if (signal.aborted) throw new HarnessError("unavailable", 503);
      await source.verify();
    };
    await verify();
    const previous = decode<{ copy: MemoryMaterialNativeCopy }>(await this.metadata.read(key));
    if (previous) {
      await verify();
      return previous.copy;
    }
    const copy = await this.destination(owner, project, {
      material,
      read: (file) => source.read(file),
      verify,
      identity: key,
      operation: memoryCopyOperationId(bucket, identity),
      signal,
    });
    await this.metadata.transaction(async (tx) => {
      if (!(await tx.get(key))) {
        await save(tx, key, copyKind, bucket, {
          copy,
          source: { packageId, id: material.id, version: material.version, checksum: identity },
        });
      }
    });
    return copy;
  }
}
