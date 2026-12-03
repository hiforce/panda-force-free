import type { RecordTransaction } from "../../storage-records/contracts.js";
import { MemoryPackageError } from "../pmf.js";
import { releaseRequestBytes } from "../../security/request-bytes.js";
import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { memoryArchiveId } from "../../../shared/project-memory/archive.js";
import { isRecord } from "../../../shared/records.js";
import type { MemoryPackageUploads } from "../pmf-uploads.js";
import type { OpenMemoryMaterials } from "../pmf-materials.js";

export function importRoutes(
  options: Pick<MemoryProjectRoutesOptions, "memory" | "remotePackages" | "materials" | "copies" | "authorize">,
  uploads: MemoryPackageUploads,
) {
  return async ({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> => {
    if (action === "memory-import" && !id && context.req.method === "GET") {
      const packageId = context.url.searchParams.get("package");
      if (packageId !== null && !memoryArchiveId.test(packageId)) throw new HarnessError("invalidInput");
      if (packageId !== null) {
        respondJson(
          context.res,
          200,
          await options.memory.archives.archiveImportRecord(principal.owner, projectId, packageId),
        );
        return;
      }
      const receipts = await options.memory.archives.archiveImports(principal.owner, projectId);
      const history = options.copies ? await options.copies.include(principal.owner, projectId, receipts) : receipts;
      respondJson(context.res, 200, history);
      return;
    }
    if ((action === "memory-import-preview" || action === "memory-import") && !id && context.req.method === "POST") {
      const { uploadId, token, unlock } = await readJsonBody(context.req, 4096);
      if (typeof uploadId !== "string" || !memoryArchiveId.test(uploadId))
        throw new MemoryPackageError("projects.memoryPackageInvalid");
      if (action === "memory-import" && (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token)))
        throw new HarnessError("invalidInput");
      if (action === "memory-import-preview" && (typeof unlock !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(unlock)))
        throw new MemoryPackageError("projects.memoryPackageUnlockFailed");
      const key =
        typeof unlock === "string" && /^[A-Za-z0-9_-]{43}$/u.test(unlock)
          ? Buffer.from(unlock, "base64url")
          : undefined;
      const requestedToken = action === "memory-import" ? (token as string) : undefined;
      const work = async (
        memory: unknown,
        opened?: OpenMemoryMaterials,
        assertCurrent?: (tx: RecordTransaction) => void | Promise<void>,
      ) => {
        if (opened && !options.materials) throw new HarnessError("notFound", 404);
        const media = opened
          ? {
              materials: opened.materials,
              assertCurrent: options.materials!.assertCurrent.bind(options.materials),
            }
          : undefined;
        if (opened && requestedToken === undefined) await opened.verify();
        if (opened && requestedToken !== undefined) {
          const review = await options.memory.archives.archiveImport(
            principal.owner,
            projectId,
            memory,
            undefined,
            options.authorize,
            assertCurrent,
            media,
          );
          if (!("token" in review) || review.withdrawn || (review.token !== requestedToken && !review.imported))
            throw new HarnessError("conflict", 409);
          if (!review.imported) await options.materials!.save(principal.owner, projectId, opened);
        }
        return options.memory.archives.archiveImport(
          principal.owner,
          projectId,
          memory,
          requestedToken,
          options.authorize,
          assertCurrent,
          media,
        );
      };
      try {
        const remote = await options.remotePackages?.withPackage(principal.owner, projectId, uploadId, key, work);
        const result = remote
          ? remote.value
          : await uploads.withPackage(principal.owner, projectId, uploadId, key, work);
        respondJson(context.res, 200, result);
      } finally {
        key?.fill(0);
        releaseRequestBytes(context.req);
      }
      return;
    }
    if (action === "memory-import-withdraw" && !id && context.req.method === "POST") {
      const { packageId } = await readJsonBody(context.req, 1024);
      if (typeof packageId !== "string" || !memoryArchiveId.test(packageId)) throw new HarnessError("invalidInput");
      respondJson(
        context.res,
        200,
        await options.memory.archives.withdrawArchive(principal.owner, projectId, packageId, options.authorize),
      );
      return;
    }
    throw new HarnessError("notFound", 404);
  };
}
