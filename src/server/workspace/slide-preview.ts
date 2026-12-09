import { createHash } from "node:crypto";
import { CreativeSlidePreviews } from "../creative/assets/slide-previews.js";
import { CreativeAssetSlots } from "../creative/assets/slots.js";
import { renderSlideDeck } from "../creative/assets/slide-renderer.js";
import { DocumentError } from "../documents/errors.js";
import { readBoundedFile } from "../security/bounded-file.js";
import { canonicalRoots, inside } from "../security/path-utils.js";
import { NativePresentation } from "../slides/office/package.js";
import { resolveLocalFile } from "./files.js";

const maxBytes = 32 * 1024 * 1024;
class SourceReadError extends Error {
  constructor(
    code: string,
    readonly status = 404,
  ) {
    super(code);
  }
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type FileOptions = Parameters<typeof resolveLocalFile>[1];

/** Reuse the isolated slide renderer; nothing is imported, published or written into the workspace. */
export class WorkspaceSlidePreviews {
  private readonly pages = new CreativeSlidePreviews();
  private readonly slots = new CreativeAssetSlots();

  async read(path: unknown, options: FileOptions, page: number, signal: AbortSignal) {
    if (!Number.isInteger(page) || page < 1 || page > 500) throw new DocumentError("invalidInput", 400);
    const release = await this.slots.acquire("workspace-slides", signal);
    try {
      const resolveSource = () => resolveLocalFile(path, { ...options, maxBytes });
      const file = resolveSource();
      if (!/\.pptx$/i.test(file.filename)) throw new DocumentError("invalidInput", 400);
      const root = canonicalRoots(options?.allowedRoots).find((value) => inside(file.path, value));
      if (!root) throw new SourceReadError("outsideRoots", 404);
      const read = () => readBoundedFile(root, file.path, maxBytes, true, SourceReadError);
      const bytes = await read();
      const revision = digest(bytes);
      signal.throwIfAborted();
      const rendered = await this.pages.readRevision(
        JSON.stringify([file.path, revision]),
        page,
        signal,
        async () => {
          signal.throwIfAborted();
          if (resolveSource().path !== file.path || digest(await read()) !== revision)
            throw new DocumentError("conflict", 409);
        },
        async (preparing) => {
          const deck = await NativePresentation.open(bytes, file.filename);
          if (deck.index.kind !== "pptx") throw new DocumentError("invalidInput", 400);
          return renderSlideDeck(bytes, preparing);
        },
      );
      return { ...rendered, digest: revision + "-" + page };
    } finally {
      release();
    }
  }
}
