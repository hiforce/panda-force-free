import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { memoryArchiveId, memoryPackageChunkBytes } from "../../../shared/project-memory/archive.js";
import { readRequestBytes, releaseRequestBytes } from "../../security/request-bytes.js";
import type { MemoryPackageUploads } from "../pmf-uploads.js";

export function uploadsRoutes(
  options: Pick<MemoryProjectRoutesOptions, "remotePackages">,
  uploads: MemoryPackageUploads,
) {
  return async ({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> => {
    if (action === "memory-upload" && !id) {
      const { req, res, url } = context;
      const upload = url.searchParams.get("upload");
      const remotePackages = options.remotePackages;
      if (upload === null && req.method === "GET") {
        respondJson(res, 200, {
          remote: (await remotePackages?.available()) ?? false,
          transfers: (await remotePackages?.list(principal.owner, projectId)) ?? [],
        });
        return;
      }
      if (upload === null && req.method === "POST") {
        const { name, size } = await readJsonBody(req, 4096);
        const remote = await remotePackages?.startUpload(principal.owner, projectId, name, size);
        respondJson(res, 201, remote ?? (await uploads.start(principal.owner, projectId, name, size)));
        return;
      }
      if (!upload || !memoryArchiveId.test(upload)) throw new HarnessError("invalidInput");
      if (req.method === "DELETE") {
        if (!(await remotePackages?.discard(principal.owner, projectId, upload)))
          await uploads.discard(principal.owner, projectId, upload);
        res.writeHead(204).end();
        return;
      }
      const remote = await remotePackages?.status(principal.owner, projectId, upload);
      if (req.method === "GET") {
        respondJson(res, 200, remote ?? uploads.status(principal.owner, projectId, upload));
        return;
      }
      if (req.method === "POST" && remote && url.searchParams.get("retry") === "1") {
        respondJson(res, 202, await remotePackages!.retry(principal.owner, projectId, upload));
        return;
      }
      const offset = Number(url.searchParams.get("offset") ?? NaN);
      if (
        req.method !== "POST" ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        req.headers["content-type"] !== "application/octet-stream"
      )
        throw new HarnessError("invalidInput");
      try {
        respondJson(
          res,
          200,
          remote
            ? await remotePackages!.append(
                principal.owner,
                projectId,
                upload,
                offset,
                await readRequestBytes(req, remote.chunkBytes!),
              )
            : await uploads.append(principal.owner, projectId, upload, offset, () =>
                readRequestBytes(req, memoryPackageChunkBytes),
              ),
        );
      } finally {
        releaseRequestBytes(req);
      }
      return;
    }
    throw new HarnessError("notFound", 404);
  };
}
