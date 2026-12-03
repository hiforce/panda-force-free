import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { memoryArchiveId } from "../../../shared/project-memory/archive.js";
import { materialRequestSignal, type MemoryMaterialPreviews } from "./material-previews.js";
import { DocumentError } from "../../documents/errors.js";
import { materialSelection } from "../materials.js";

export function materialsRoutes(
  options: Pick<MemoryProjectRoutesOptions, "memory" | "materials" | "copies" | "authorize">,
  previews: MemoryMaterialPreviews,
) {
  return {
    async read({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (action === "memory-materials" && !id && context.req.method === "GET" && options.materials) {
        const type = context.url.searchParams.get("type");
        if (type !== "document" && type !== "files") throw new HarnessError("invalidInput");
        const cursor = context.url.searchParams.get("cursor") ?? undefined;
        if (cursor && cursor.length > 512) throw new HarnessError("invalidInput");
        respondJson(context.res, 200, await options.materials.catalog(principal.owner, projectId, type, cursor));
        return;
      }
      if (
        (action === "memory-material" || action === "memory-material-preview") &&
        !id &&
        context.req.method === "GET" &&
        options.materials
      ) {
        const packageId = context.url.searchParams.get("package") ?? "";
        const material = context.url.searchParams.get("id") ?? "";
        const digest = context.url.searchParams.get("digest") ?? "";
        const name = context.url.searchParams.get("name") ?? "";
        if (
          !memoryArchiveId.test(packageId) ||
          !/^[\w-]{1,128}$/u.test(material) ||
          !/^[a-f0-9]{64}$/u.test(digest) ||
          name.length < 1 ||
          name.length > 240
        )
          throw new HarnessError("invalidInput");
        const authorize = async () => {
          await options.authorize(principal.owner, projectId, "read");
          return options.memory.archives.archiveMaterial(principal.owner, projectId, packageId, material, digest, name);
        };
        const stored = await authorize();
        const read = () =>
          options.materials!.read(principal.owner, projectId, stored.checksum, digest, stored.file.size);
        if (action === "memory-material-preview") {
          const { signal, release } = materialRequestSignal(context);
          try {
            await previews.respond(
              context,
              {
                identity: ["package", principal.owner, projectId, packageId, material, digest],
                kind: stored.kind,
                file: stored.file,
                verify: authorize,
                read,
              },
              signal,
            );
          } finally {
            release();
          }
          return;
        }
        const bytes = await read();
        await authorize();
        const filename = encodeURIComponent(stored.file.name).replace(
          /[!'()*]/gu,
          (character) => "%" + character.charCodeAt(0).toString(16),
        );
        context.res
          .writeHead(200, {
            "content-type": "application/octet-stream",
            "cache-control": "private, no-store",
            "content-disposition": "attachment; filename*=UTF-8''" + filename,
            "content-length": bytes.length,
            "x-content-type-options": "nosniff",
          })
          .end(bytes);
        return;
      }
      throw new HarnessError("notFound", 404);
    },
    async copy({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (
        action === "memory-material-copy" &&
        !id &&
        context.req.method === "POST" &&
        options.materials &&
        options.copies
      ) {
        const { packageId, materialId } = await readJsonBody(context.req, 2048);
        if (
          typeof packageId !== "string" ||
          !memoryArchiveId.test(packageId) ||
          typeof materialId !== "string" ||
          !/^[\w-]{1,128}$/u.test(materialId)
        )
          throw new HarnessError("invalidInput");
        const { owner } = principal;
        const stored = await options.memory.archives.archiveMaterialSource(owner, projectId, packageId, materialId);
        const { signal, release } = materialRequestSignal(context);
        try {
          const copy = await options.copies.copy(
            owner,
            projectId,
            {
              packageId,
              material: stored.material,
              read: (file) => options.materials!.read(owner, projectId, stored.checksum, file.digest, file.size),
              async verify() {
                await options.authorize(owner, projectId, "contribute");
                const current = await options.memory.archives.archiveMaterialSource(
                  owner,
                  projectId,
                  packageId,
                  materialId,
                );
                if (stored.checksum !== current.checksum) throw new HarnessError("conflict", 409);
              },
            },
            signal,
          );
          respondJson(context.res, 200, copy);
        } catch (error) {
          if (!(error instanceof DocumentError)) throw error;
          const messageId =
            error.status === 413
              ? "projects.memoryNativeCopyTooLarge"
              : error.status === 404
                ? "harness.errorNotFound"
                : error.status === 409
                  ? "harness.errorConflict"
                  : "projects.memoryNativeCopyUnavailable";
          respondJson(context.res, error.status, { error: messageId, messageId, code: error.code });
        } finally {
          release();
        }
        return;
      }
      throw new HarnessError("notFound", 404);
    },
    async exportPreview({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (action === "memory-export-preview" && !id && context.req.method === "GET" && options.materials) {
        const query = context.url.searchParams;
        const [selected] = materialSelection([
          { id: query.get("id"), version: query.get("version"), kind: query.get("kind") },
        ]);
        const source = await options.materials.preview(principal.owner, projectId, selected!);
        const { signal, release } = materialRequestSignal(context);
        try {
          await previews.respond(
            context,
            {
              ...source,
              async verify() {
                await options.authorize(principal.owner, projectId, "read");
                await source.verify();
              },
            },
            signal,
          );
        } finally {
          release();
        }
        return;
      }
      throw new HarnessError("notFound", 404);
    },
  };
}
