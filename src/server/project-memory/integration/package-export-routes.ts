import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { materialRequestSignal, type MemoryMaterialPreviews } from "./material-previews.js";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  memoryArchiveMaxBytes,
  memoryPackageExtension,
  memoryPackageMediaType,
} from "../../../shared/project-memory/archive.js";
import { encodeMemoryPackage, memoryPackageRecipient } from "../pmf.js";
import { prepareMemoryMaterials } from "../pmf-materials.js";
import { materialSelection } from "../materials.js";

export function exportRoutes(
  options: Pick<MemoryProjectRoutesOptions, "memory" | "materials" | "authorize">,
  previews: MemoryMaterialPreviews,
) {
  return async ({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> => {
    if (action === "memory-export" && !id && context.req.method === "GET") {
      respondJson(context.res, 200, {
        references: await options.memory.archives.exportCitations(principal.owner, projectId),
      });
      return;
    }
    if (action === "memory-export" && !id && context.req.method === "POST") {
      const { publicKey, materials } = await readJsonBody(context.req, memoryArchiveMaxBytes);
      const recipient = memoryPackageRecipient(publicKey);
      const selection = materialSelection(materials);
      if (selection.length && !options.materials) throw new HarnessError("notFound", 404);
      const { signal, release } = materialRequestSignal(context);
      const captured = await (async () => {
        try {
          return selection.length
            ? await options.materials!.exportMaterials(principal.owner, projectId, selection, (source, anchors) =>
                previews.validate(source, anchors, signal),
              )
            : undefined;
        } finally {
          release();
        }
      })();
      await options.authorize(principal.owner, projectId, "read");
      const archive = await options.memory.archives.exportArchive(principal.owner, projectId, captured?.materials);
      const name = `panda-project-memory-${archive.packageId.slice(0, 8)}${memoryPackageExtension}`;
      const headers = {
        "content-type": memoryPackageMediaType,
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="${name}"`,
        "x-content-type-options": "nosniff",
      };
      if (captured) {
        const pack = prepareMemoryMaterials(
          { version: 2, memory: archive, materials: captured.materials },
          captured.read,
        );
        await options.authorize(principal.owner, projectId, "read");
        context.res.writeHead(200, headers);
        await pipeline(Readable.from(pack(recipient)), context.res);
        return;
      }
      const bytes = encodeMemoryPackage(archive, recipient);
      context.res.writeHead(200, { ...headers, "content-length": bytes.length }).end(bytes);
      return;
    }
    throw new HarnessError("notFound", 404);
  };
}
