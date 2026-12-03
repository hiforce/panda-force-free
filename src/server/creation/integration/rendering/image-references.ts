import sharp from "sharp";
import { DocumentError } from "../../../documents/errors.js";
import { CreationError, CreationWriteError } from "../../contracts.js";
import type { CreationMaterialPort } from "../../materials.js";
import type { CreationMessages } from "../../messages/service.js";
import type { CreationRenderContext } from "../../runtime/rendering.js";
import { creationUuid } from "../../validation.js";
import type { CreationAssetAccess } from "../media-output.js";

/** Only captured originals and material images belonging to this creation enter the renderer. */
export async function creationImageReferences(
  context: Pick<CreationRenderContext, "task" | "input">,
  args: Record<string, unknown>,
  maxReferences: number,
  options: {
    assets: CreationAssetAccess;
    materials?: CreationMaterialPort;
    messages?: Pick<CreationMessages, "context">;
  },
): Promise<Uint8Array[]> {
  const task = context.task;
  const updates = (await options.messages?.context(task.owner, task.id)) ?? [];
  const materials = new Map((context.input.materials ?? []).map((m) => [m.id, m]));
  for (const update of updates) for (const material of update.payload.materials) materials.set(material.id, material);
  const rawIds = args.materialIds ?? [];
  if (
    !Array.isArray(rawIds) ||
    rawIds.length > 2 ||
    (args.previousImage !== undefined && typeof args.previousImage !== "boolean") ||
    rawIds.length + (args.previousImage ? 1 : 0) > maxReferences
  )
    throw new CreationError("invalidInput");
  const ids = rawIds.map(creationUuid);
  if (new Set(ids).size !== ids.length) throw new CreationError("invalidInput");
  const images: Uint8Array[] = [];
  if (args.previousImage) {
    const previous = context.input.previousAsset?.artifact;
    if (!previous || previous.kind !== "image") throw new CreationError("notFound");
    const source = await (
      await options.assets(task.owner, previous.projectId)
    )
      .original(previous.projectId, previous.assetId)
      .catch((error) => {
        throw new CreationWriteError(
          error instanceof DocumentError && error.code === "notFound" ? "targetChanged" : "writeUnavailable",
          error,
        );
      });
    if (source.asset.version !== previous.version || source.asset.source.digest !== previous.source.digest)
      throw new CreationWriteError("targetChanged", new CreationError("conflict"));
    images.push(
      source.bytes.length <= 8 * 1024 * 1024
        ? source.bytes
        : await sharp(source.bytes, { limitInputPixels: 40_000_000 })
            .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
            .png()
            .toBuffer(),
    );
  }
  for (const id of ids) {
    const material = materials.get(id);
    if (!options.materials || !material || material.kind !== "image") throw new CreationError("notFound");
    const source = await options.materials.read(task.owner, material, 0, task.target.locale),
      data = source.images?.[0],
      match = data?.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]*={0,2})$/);
    if (!source.success || source.images?.length !== 1 || !match || match[1]!.length > 12000000)
      throw new CreationError("invalidInput");
    images.push(Buffer.from(match[1]!, "base64"));
  }
  return images;
}
