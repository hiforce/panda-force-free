import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryArchiveImport } from "../../shared/project-memory/archive.js";
import {
  memoryMaterialCitationId,
  memoryMaterialOriginals,
  type MemoryMaterialSelection,
  type MemoryPackageMaterial,
} from "../../shared/project-memory/materials.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "../harness/ports.js";
import { decode, save } from "../harness/records.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryMaterialSearch } from "./material-search.js";
import { materialDigest } from "./materials.js";
import {
  archiveGrantKey,
  archiveGrantKind,
  archiveImportKey,
  archiveImportKind,
  archiveRecords,
  assertArchiveOrigin,
  createMemoryArchive,
  importSummary,
  parseMemoryArchive,
  prepareArchiveImport,
  type MemoryArchiveAuthorize,
  type MemoryArchiveGrant,
  type MemoryArchiveReceipt,
} from "./portability.js";
import { digest, entryId, evidenceKey, evidenceKind, namespace, type MemoryEvidence } from "./records.js";
import { appendMemoryVersions } from "./timeline.js";

type Tx = HarnessMetadataTransaction;

export class MemoryArchives {
  constructor(
    private readonly metadata: Pick<HarnessMetadata, "transaction" | "read" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly materialSearch: Pick<ProjectMemoryMaterialSearch, "enqueue" | "withdraw"> | undefined,
    private readonly now: () => number,
    private readonly refreshClaims: (
      tx: Tx,
      owner: string,
      project: string,
      entries: Map<string, { id: string; key: string }>,
    ) => Promise<void>,
    private readonly enqueueConflicts: (
      tx: Tx,
      owner: string,
      project: string,
      groups: ReadonlyMap<string, MemoryEvidence[]>,
      affected: ReadonlySet<string>,
    ) => Promise<void>,
    private readonly dirtyIndexes: (tx: Tx, owner: string, project: string) => Promise<void>,
  ) {}

  async exportCitations(owner: string, project: string) {
    return this.metadata.transaction(async (tx) => {
      const { groups } = await this.evidence.read(owner, project, tx);
      const archive = createMemoryArchive(archiveRecords(groups), this.now());
      return archive.records.map(({ key, scope }) => ({ key, scope }));
    });
  }

  async exportArchive(owner: string, project: string, materials?: MemoryPackageMaterial[]) {
    return this.metadata.transaction(async (tx) => {
      const bucket = namespace(owner, project);
      const { groups } = await this.evidence.read(owner, project, tx);
      const archive = createMemoryArchive(archiveRecords(groups), this.now());
      if (materials?.some((material) => material.anchors?.length)) {
        const available = new Set(archive.records.map(memoryMaterialCitationId));
        if (
          materials.some((material) =>
            material.anchors?.some((anchor) => !available.has(memoryMaterialCitationId(anchor))),
          )
        )
          throw new HarnessError("conflict", 409);
      }
      await save(tx, archiveGrantKey(archive.packageId), archiveGrantKind, bucket, {
        owner,
        project,
        checksum: archive.checksum,
        ...(materials
          ? {
              materialDigest: materialDigest(materials),
              sources: materials.map(({ id, kind, version }) => ({ id, kind, version })),
            }
          : {}),
      } satisfies MemoryArchiveGrant);
      return archive;
    });
  }

  async archiveImports(owner: string, project: string) {
    const rows = await this.metadata.list(archiveImportKind, namespace(owner, project), { limit: 30 });
    return rows.map((row) => importSummary(decode<MemoryArchiveReceipt>(row)!));
  }

  async archiveImport(
    owner: string,
    project: string,
    input: unknown,
    token: string | undefined,
    authorize: MemoryArchiveAuthorize,
    assertStaged?: (tx: HarnessMetadataTransaction) => void | Promise<void>,
    media?: {
      materials: MemoryPackageMaterial[];
      assertCurrent(owner: string, project: string, source: MemoryMaterialSelection): Promise<void>;
    },
  ) {
    const archive = parseMemoryArchive(input);
    const mediaDigest = media && materialDigest(media.materials);
    const bucket = namespace(owner, project);
    const key = archiveImportKey(bucket, archive.packageId);
    return this.metadata.transaction(async (tx) => {
      await authorize(owner, project, "contribute");
      await assertStaged?.(tx);
      const receipt = decode<MemoryArchiveReceipt>(await tx.get(key)) ?? undefined;
      if (receipt && (receipt.checksum !== archive.checksum || receipt.materialDigest !== mediaDigest))
        throw new HarnessError("conflict", 409);
      if (token !== undefined && receipt) {
        if (receipt.withdrawn) throw new HarnessError("conflict", 409);
        return importSummary(receipt);
      }
      const { groups } = await this.evidence.read(owner, project, tx);
      const grant = decode<MemoryArchiveGrant>(await tx.get(archiveGrantKey(archive.packageId)));
      if (grant && !receipt) {
        if (grant.owner !== owner) throw new HarnessError("forbidden", 403);
        if (grant.checksum !== archive.checksum || grant.materialDigest !== mediaDigest)
          throw new HarnessError("conflict", 409);
        await authorize(owner, grant.project);
        for (const source of grant.sources ?? []) await media!.assertCurrent(owner, grant.project, source);
        const origin = grant.project === project ? { groups } : await this.evidence.read(owner, grant.project, tx);
        assertArchiveOrigin(archive, archiveRecords(origin.groups));
      }
      const { preview, changes } = prepareArchiveImport(bucket, archive, groups, receipt);
      if (mediaDigest) preview.token = digest([preview.token, mediaDigest]);
      if (media) preview.materials = media.materials;
      if (token === undefined) return preview;
      if (preview.token !== token) throw new HarnessError("conflict", 409);

      const importedAt = this.now();
      const affected: Array<{ id: string; key: string }> = [];
      for (const { key, scope, values } of changes) {
        affected.push({ id: entryId(key, scope), key });
        for (const value of values) {
          const id = digest([bucket, archive.packageId, key, scope, value]);
          const row: MemoryEvidence = {
            id,
            key,
            scope,
            value,
            replaces: false,
            packageId: archive.packageId,
            recordedAt: importedAt,
          };
          await save(tx, evidenceKey(id), evidenceKind, bucket, row);
        }
      }
      const summary: MemoryArchiveImport = {
        packageId: archive.packageId,
        added: preview.added,
        conflict: preview.conflict,
        duplicate: preview.duplicate,
        invalid: preview.invalid,
        importedAt,
        withdrawn: false,
        ...(media ? { materials: media.materials } : {}),
      };
      const imported: MemoryArchiveReceipt = { ...summary, checksum: archive.checksum, materialDigest: mediaDigest };
      await save(tx, key, archiveImportKind, bucket, imported);
      await this.materialSearch?.enqueue(tx, owner, project, imported);
      if (affected.length) {
        await this.refreshClaims(tx, owner, project, new Map(affected.map((item) => [item.id, item])));
      }
      return summary;
    });
  }

  async archiveImportRecord(owner: string, project: string, packageId: string) {
    const receipt = decode<MemoryArchiveReceipt>(
      await this.metadata.read(archiveImportKey(namespace(owner, project), packageId)),
    );
    if (!receipt || receipt.withdrawn) throw new HarnessError("notFound", 404);
    return importSummary(receipt);
  }

  async archiveMaterialSource(owner: string, project: string, packageId: string, id: string) {
    const receipt = decode<MemoryArchiveReceipt>(
      await this.metadata.read(archiveImportKey(namespace(owner, project), packageId)),
    );
    const material = receipt?.materials?.find((item) => item.id === id);
    if (!material || receipt?.withdrawn || !receipt?.materialDigest) throw new HarnessError("notFound", 404);
    return { checksum: receipt.materialDigest, material };
  }

  async archiveMaterial(owner: string, project: string, packageId: string, id: string, digest: string, name: string) {
    const { checksum, material } = await this.archiveMaterialSource(owner, project, packageId, id);
    const file = memoryMaterialOriginals(material).find((item) => item.digest === digest && item.name === name);
    if (!file) throw new HarnessError("notFound", 404);
    return { checksum, file, kind: material.kind };
  }

  async withdrawArchive(owner: string, project: string, id: string, authorize?: MemoryArchiveAuthorize) {
    return this.metadata.transaction(async (tx) => {
      await authorize?.(owner, project, "contribute");
      const bucket = namespace(owner, project);
      const key = archiveImportKey(bucket, id);
      const receipt = decode<MemoryArchiveReceipt>(await tx.get(key));
      if (!receipt) throw new HarnessError("notFound", 404);
      if (receipt.withdrawn) return importSummary(receipt);
      const affected = new Set<string>();
      for (const row of await tx.list(evidenceKind, bucket)) {
        const item = decode<MemoryEvidence>(row)!;
        if (item.packageId !== id) continue;
        affected.add(entryId(item.key, item.scope));
        await tx.remove(row.id, row.revision);
      }
      receipt.withdrawn = true;
      await save(tx, key, archiveImportKind, bucket, receipt);
      await this.materialSearch?.withdraw(tx, owner, project, receipt);
      if (affected.size) {
        const { groups } = await this.evidence.read(owner, project, tx);
        await this.enqueueConflicts(tx, owner, project, groups, affected);
        await this.dirtyIndexes(tx, owner, project);
        await appendMemoryVersions(tx, bucket, [...affected], groups, this.now(), "withdraw");
      }
      return importSummary(receipt);
    });
  }
}
