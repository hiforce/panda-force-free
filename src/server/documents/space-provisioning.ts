import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { metadataFailure, type MetadataStore } from "../../shared/async-value.js";
import type { DocumentEngine, DocumentSpace, DocumentSpaceInput } from "../../shared/documents/contracts.js";
import { ThemeSelectionError, type SiteThemeCatalog } from "../../shared/presentation/themes.js";
import { StorageEvaluation, type StorageMode, type StorageResult } from "../../shared/storage/session.js";
import { DocumentError } from "./errors.js";
import { persistManagedSpace } from "./managed-space-root.js";
import type { DocumentSourceReader } from "./source-reader.js";
import { expectedVersion, spaceInput, text } from "./validation.js";

interface SpaceProvisioningPorts<M extends StorageMode> {
  sources: Pick<DocumentSourceReader, "inspect">;
  managedRoot: string;
  spaces: {
    create(input: DocumentSpaceInput, root: string, id: string): StorageResult<M, DocumentSpace>;
    setTheme(id: string, theme: string, version: number): StorageResult<M, DocumentSpace>;
    confirmMissing?(id: string): Promise<boolean>;
  };
  themes: MetadataStore<SiteThemeCatalog>;
  projectAccess(id: string): unknown;
  space(id: string): StorageResult<M, DocumentSpace>;
}

/** Provision new managed roots and validate themes without changing either store's transaction. */
export class DocumentSpaceProvisioning<M extends StorageMode> {
  private readonly flow: StorageEvaluation<M>;

  constructor(
    private readonly mode: M,
    private readonly ports: SpaceProvisioningPorts<M>,
  ) {
    this.flow = new StorageEvaluation(mode, "document space");
  }

  async create(value: unknown) {
    const input = spaceInput(value);
    return this.flow.step(this.ports.projectAccess(input.projectId), () =>
      this.flow.step(this.validateTheme(input.theme, input.engine), () => this.prepare(input)),
    );
  }

  updateTheme(id: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.ports.space(id), (space) =>
        this.flow.step(this.validateTheme(text(value.theme, 100), space.engine), (theme) =>
          this.ports.spaces.setTheme(id, theme, expectedVersion(value.version)),
        ),
      ),
    );
  }

  private prepare(input: DocumentSpaceInput) {
    const id = randomUUID();
    let writing = false;
    const create = (source: string) =>
      this.flow.step(this.ports.projectAccess(input.projectId), () => {
        writing = true;
        return this.ports.spaces.create(input, source, id);
      });
    if (input.sourceMode === "external")
      return this.ports.sources.inspect(input.sourceRoot!).then((source) => {
        if (source.engine !== input.engine) throw new DocumentError("invalidInput");
        return create(source.root);
      });
    const root = join(this.ports.managedRoot, id),
      source = join(root, "source");
    mkdirSync(source, { recursive: true, mode: 0o700 });
    return persistManagedSpace(
      root,
      () => create(source),
      this.mode === "async"
        ? async () => !writing || ((await this.ports.spaces.confirmMissing?.(id)) ?? false)
        : undefined,
    );
  }

  private validateTheme(reference: string, engine: DocumentEngine) {
    return metadataFailure(
      () => this.ports.themes.validate(reference, engine),
      (error) => {
        if (error instanceof ThemeSelectionError) throw new DocumentError(error.code);
        throw error;
      },
    );
  }
}
