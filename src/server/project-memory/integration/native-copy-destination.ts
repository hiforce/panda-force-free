import { basename } from "node:path";
import { CREATIVE_ASSET_LIMITS } from "../../../shared/creative/assets.js";
import { richBodyImageIds } from "../../../shared/documents/rich-body.js";
import { assetContentUrl } from "../../../shared/documents/syntax/images.js";
import {
  memoryMaterialOriginals,
  type MemoryMaterialFile,
  type MemoryPackageMaterial,
} from "../../../shared/project-memory/materials.js";
import type { CreativeSaveInput } from "../../creative/assets/prepare.js";
import type { FileCreativeAssets } from "../../creative/assets/service.js";
import type { PreparedDocumentCreation } from "../../documents/creation-port.js";
import { DocumentError } from "../../documents/errors.js";
import type { FileDocumentNavigation } from "../../documents/files/navigation/service.js";
import { richDocumentFromMarkdown, richDocumentInput } from "../../documents/rich-codec.js";
import { MAX_DOCUMENT_BYTES } from "../../documents/validation.js";
import type { MemoryNativeCopyDestination, NativeCopySource } from "../native-copy-port.js";
import { memoryCopyOperationId } from "../native-copies.js";

const invalid = () => new DocumentError("invalidInput", 400);

function fileForMarkdownImage(source: string, files: readonly MemoryMaterialFile[]) {
  if (/^(?:[a-z]+:|[\\/])/iu.test(source) || /[?#]/u.test(source)) return;
  const name = basename(decodeURIComponent(source));
  const matches = files.filter((file) => file.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}

async function documentContent(source: Pick<NativeCopySource, "material" | "read">): Promise<PreparedDocumentCreation> {
  const { material, read } = source;
  const [original, ...images] = memoryMaterialOriginals(material);
  const text = new TextDecoder("utf-8", { fatal: true });
  const storedBody = material.files.find((file) => file.digest === material.document?.richBody);
  const bindings = new Map(material.document?.images.map((item) => [item.source, item.digest]));
  const embedded = new Map<string, MemoryMaterialFile>();
  let body;
  if (storedBody) {
    body = richDocumentInput(JSON.parse(text.decode(await read(storedBody)))).body;
    for (const id of richBodyImageIds(body)) {
      const digest = bindings.get(assetContentUrl(id));
      const file = images.find((item) => item.digest === digest);
      if (!file) throw invalid();
      embedded.set(id, file);
    }
  } else {
    if (!original || original.size > MAX_DOCUMENT_BYTES) throw new DocumentError("tooLarge", 413);
    body = richDocumentFromMarkdown(text.decode(await read(original)), (reference) => {
      const associated = bindings.get(reference);
      const file = associated
        ? images.find((item) => item.digest === associated)
        : fileForMarkdownImage(reference, images);
      if (!file) throw invalid();
      const id = memoryCopyOperationId("document-image", file.digest);
      embedded.set(id, file);
      return assetContentUrl(id);
    });
  }
  if (embedded.size > 64 || [...embedded.values()].reduce((sum, file) => sum + file.size, 0) > 48 * 1024 * 1024)
    throw new DocumentError("assetTooLarge", 413);
  const prepared: PreparedDocumentCreation["images"] = await Promise.all(
    [...embedded].map(async ([id, file]) => ({ id, name: file.name, bytes: await read(file) })),
  );
  return { body, images: prepared };
}

type NativeCopyTarget = {
  navigation: Pick<FileDocumentNavigation, "appendFromSource">;
  creations: Pick<FileCreativeAssets, "save">;
};

export function fileMemoryCopies(
  destination: (owner: string, project: string, kind: MemoryPackageMaterial["kind"]) => Promise<NativeCopyTarget>,
): MemoryNativeCopyDestination {
  return async (owner, project, source) => {
    const { material, operation, identity, signal, verify } = source;
    const target = await destination(owner, project, material.kind);
    const locale = material.locale ?? "en";
    if (material.kind === "document") {
      const result = await target.navigation.appendFromSource(
        owner,
        { id: operation, projectId: project, parentId: null, title: material.title, locale },
        { identity, verify, prepare: () => documentContent(source) },
      );
      return { kind: "document", id: result.operation.documentId };
    }
    const [original, ...files] = material.files;
    const limits = CREATIVE_ASSET_LIMITS;
    if (
      !original ||
      original.size > limits.sourceBytes ||
      files.some((file) => file.size > limits.resourceBytes) ||
      material.files.reduce((sum, file) => sum + file.size, 0) > limits.totalBytes
    )
      throw new DocumentError("tooLarge", 413);
    const id = "c-" + operation;
    const input: CreativeSaveInput = {
      id,
      operationId: operation,
      expectedVersion: null,
      kind: material.kind,
      title: material.title,
      locale,
      name: original.name,
      bytes: await source.read(original),
      resources: await Promise.all(files.map(async (file) => ({ name: file.name, bytes: await source.read(file) }))),
    };
    const saveOriginal = () => target.creations.save(owner, project, input, signal, verify);
    try {
      await saveOriginal();
    } catch (error) {
      if (!(error instanceof DocumentError) || error.code !== "conflict") throw error;
      // A concurrent copy may have just committed this operation and can now be replayed.
      await verify();
      await saveOriginal();
    }
    return { kind: "asset", id };
  };
}
