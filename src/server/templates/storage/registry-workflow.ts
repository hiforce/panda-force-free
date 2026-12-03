import { StorageSession, type StorageMode, type StorageTransaction } from "../../../shared/storage/session.js";
import type { PortableInstallReceipt, PortableTemplateOrigin } from "../../../shared/templates/portable/registry.js";
import type { VerifiedPortableTemplate } from "../../../shared/templates/portable/contracts.js";
import type { PortableRegistryMutation, PortableRegistryStore } from "../portable/ports.js";
import { PortableRegistryError } from "../portable/errors.js";
import {
  portableInstallOperation,
  portableTemplateRecord,
  type portableRegistryRecords,
  type RegistrySizes,
  type TemplateVersion,
} from "./registry-records.js";

type Transactions<M extends StorageMode> = {
  snapshot: StorageTransaction<M>["transaction"];
  operation: StorageTransaction<M>["transaction"];
  write: StorageTransaction<M>["transaction"];
};
type Install = {
  origin: PortableTemplateOrigin;
  mutation: PortableRegistryMutation;
  results: PortableInstallReceipt["results"];
};

/** Registry policy and receipt behavior are shared inside the transaction supplied by each adapter. */
export class PortableRegistryWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly operations: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  constructor(
    mode: M,
    private readonly rows: ReturnType<typeof portableRegistryRecords>,
    transactions: Transactions<M>,
  ) {
    this.reads = new StorageSession(mode, { transaction: transactions.snapshot }, "portable template snapshot");
    this.operations = new StorageSession(mode, { transaction: transactions.operation }, "portable template operation");
    this.writes = new StorageSession(mode, { transaction: transactions.write }, "portable template mutation");
  }
  private revision() {
    return this.reads.step(this.rows.revision(), (row) => row!.revision);
  }
  private get(id: string, version: string) {
    return this.reads.step(this.rows.template(id, version), (row) => {
      if (!row) throw new PortableRegistryError("notInstalled");
      return portableTemplateRecord(row);
    });
  }
  snapshot() {
    return this.reads.transaction(() =>
      this.reads.step(this.revision(), (revision) =>
        this.reads.step(this.rows.list(), (rows) => ({ revision, templates: rows.map(portableTemplateRecord) })),
      ),
    );
  }
  detail(id: string, version: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.revision(), (revision) =>
        this.reads.step(this.get(id, version), (template) => ({ revision, template })),
      ),
    );
  }
  operation(actor: string, operationId: string) {
    return this.operations.transaction(() =>
      this.operations.step(this.rows.operation(actor, operationId), portableInstallOperation),
    );
  }
  replay(actor: string, operationId: string, request: string) {
    return this.operations.transaction(() =>
      this.operations.step(this.operation(actor, operationId), (operation) => {
        if (!operation) return null;
        if (operation.request !== request) throw new PortableRegistryError("operationConflict");
        return operation.receipt;
      }),
    );
  }
  install(
    templates: readonly VerifiedPortableTemplate[],
    origin: PortableTemplateOrigin,
    mutation: PortableRegistryMutation,
  ) {
    return this.writes.transaction(() =>
      this.writes.step(
        this.replay(mutation.actor, mutation.operationId, mutation.request),
        (replay) =>
          replay ||
          this.writes.step(this.check(mutation.expectedRevision), () =>
            this.writes.step(this.checkDraft(templates, origin, mutation.actor), () =>
              this.installSelected(templates, { origin, mutation, results: [] }),
            ),
          ),
      ),
    );
  }
  private checkDraft(templates: readonly VerifiedPortableTemplate[], origin: PortableTemplateOrigin, actor: string) {
    if (origin.kind !== "authoring") return;
    return this.writes.step(this.rows.draft(origin.draftId, actor), (draft) => {
      if (
        !draft ||
        draft.removed ||
        draft.revision !== origin.revision ||
        draft.digest !== origin.digest ||
        templates.length !== 1 ||
        templates[0]!.digest !== origin.digest
      )
        throw new PortableRegistryError("draftConflict");
    });
  }
  private installSelected(templates: readonly VerifiedPortableTemplate[], install: Install) {
    return this.writes.step(this.rows.sizes(), (sizes) =>
      this.writes.step(
        this.writes.sequence(templates, (template) => this.installVersion(template, sizes!, install)),
        () =>
          this.writes.step(this.revision(), (revision) => {
            const receipt = {
              operationId: install.mutation.operationId,
              revision,
              source: install.origin,
              results: install.results,
            };
            return this.writes.step(this.rows.record(receipt, install.mutation), () => receipt);
          }),
      ),
    );
  }
  private installVersion(
    value: VerifiedPortableTemplate,
    sizes: RegistrySizes,
    { origin, mutation, results }: Install,
  ) {
    const manifest = value.manifest;
    const version = { id: manifest.id, version: manifest.version, digest: value.digest };
    return this.writes.step(this.rows.digest(version.id, version.version), (existing) => {
      if (existing) {
        if (existing.digest !== version.digest) throw new PortableRegistryError("immutableVersion");
        results.push({ ...version, status: "retained" });
        return;
      }
      const metadata = JSON.stringify(manifest);
      sizes.count++;
      sizes.bytes += Buffer.byteLength(metadata);
      if (sizes.count > 1024 || sizes.bytes > 64 * 1024 * 1024) throw new PortableRegistryError("storageFull");
      return this.writes.step(this.rows.lineage(version.id), (lineage) =>
        this.writes.step(this.rows.install(version, metadata, origin, mutation), () =>
          this.writes.step(lineage!.count ? undefined : this.rows.head(version), () =>
            this.writes.step(this.audit("install", version, mutation.actor, mutation.now), () => {
              results.push({ ...version, status: "installed" });
            }),
          ),
        ),
      );
    });
  }
  state(...[id, version, action, actor, expected, now]: Parameters<PortableRegistryStore["state"]>) {
    return this.writes.transaction(() =>
      this.writes.step(this.check(expected), () =>
        this.writes.step(this.get(id, version), (value) => {
          if (action === "activate" && !value.enabled) throw new PortableRegistryError("templateDisabled");
          const enabled = action === "enable";
          if (action === "activate" ? value.active : value.enabled === enabled) return value;
          const change =
            action === "activate"
              ? this.rows.head(value)
              : this.writes.step(this.rows.enable(value, enabled), () =>
                  enabled ? undefined : this.rows.dropHead(value),
                );
          return this.writes.step(change, () =>
            this.writes.step(this.audit(action, value, actor, now), () => this.get(id, version)),
          );
        }),
      ),
    );
  }
  private check(expected: number) {
    return this.writes.step(this.revision(), (revision) => {
      if (revision !== expected) throw new PortableRegistryError("registryConflict");
    });
  }
  private audit(action: string, version: TemplateVersion, actor: string, now: number) {
    return this.writes.step(this.rows.bump(), () =>
      this.writes.step(this.revision(), (revision) => this.rows.audit(revision, action, version, actor, now)),
    );
  }
}
