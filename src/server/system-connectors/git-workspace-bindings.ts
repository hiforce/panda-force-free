import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { stableJson } from "../../shared/stable-json.js";
import type {
  ConnectorSettings,
  GitWorkspaceBindingView,
  GitWorkspaceAccess,
} from "../../shared/connectors/contracts.js";
import type { CredentialEncryption, SecretEnvelope } from "../security/crypto/contracts.js";
import type { RecordStore, StoredRecord } from "../storage-records/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ConnectorPrincipal, GitWorkspaceConnectorProvider } from "./ports.js";
import { ConnectorError } from "./errors.js";
import {
  inspectGitWorkspace,
  inspectGitWorkspaceConfig,
  installGitWorkspaceConfig,
  uninstallGitWorkspaceConfig,
  managedInclude,
} from "./git-workspace-config.js";
import { gitTarget, parseGitEndpoint } from "./git-settings.js";

export const gitWorkspaceRecordKind = "system-git-workspace";
const owner = "installation";
const storageId = (id: string) => gitWorkspaceRecordKind + ":" + id;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const bindingScope = (settings: ConnectorSettings) => hash(stableJson(settings));
const hex = /^[a-f0-9]{64}$/;
interface StoredBinding extends Omit<GitWorkspaceBindingView, "revision"> {
  scope: string;
  secretId: string;
  cleared?: true;
  token: SecretEnvelope;
}
function admin(principal: ConnectorPrincipal) {
  if (!principal.administrator || !principal.owner) throw new ConnectorError("forbidden");
}
function secretBinding(record: Pick<StoredBinding, "id" | "secretId">) {
  return { connectionId: record.secretId, connectorId: gitWorkspaceRecordKind, ownerId: owner + ":" + record.id };
}
function view(record: StoredBinding, revision: number): GitWorkspaceBindingView {
  const { scope: _scope, token: _token, secretId: _secretId, cleared: _cleared, ...publicView } = record;
  return { ...publicView, revision };
}
function decode(row: StoredRecord | null) {
  if (!row) throw new ConnectorError("notFound");
  try {
    const record = JSON.parse(row.data) as StoredBinding;
    if (
      row.kind !== gitWorkspaceRecordKind ||
      row.owner !== owner ||
      !hex.test(record.id) ||
      storageId(record.id) !== row.id ||
      !hex.test(record.scope) ||
      typeof record.workspace !== "string" ||
      hash(record.workspace) !== record.id ||
      (record.projectId !== undefined &&
        (typeof record.projectId !== "string" ||
          typeof record.relativePath !== "string" ||
          !/^code\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(record.relativePath))) ||
      (record.projectId === undefined && record.relativePath !== undefined) ||
      (record.checkoutOnly !== undefined &&
        (record.checkoutOnly !== true || !record.projectId || record.access !== "read")) ||
      typeof record.repository !== "string" ||
      typeof record.connectorId !== "string" ||
      !["read", "read-write"].includes(record.access) ||
      typeof record.revoked !== "boolean" ||
      typeof record.secretId !== "string" ||
      (record.cleared !== undefined && (record.cleared !== true || !record.revoked)) ||
      !record.token
    )
      throw new Error("Invalid binding record");
    return { record, row };
  } catch {
    throw new ConnectorError("unavailable");
  }
}
type Configuration = (record: GitWorkspaceBindingView, token: string) => ReadonlyArray<readonly [string, string]>;

export class GitWorkspaceBindings {
  private readonly active = new Set<string>();
  constructor(
    private readonly store: RecordStore,
    private readonly cipher: CredentialEncryption,
    private readonly connectors: GitWorkspaceConnectorProvider,
    private readonly allows: (directory: string) => boolean,
    private readonly config: Configuration,
    private readonly projectMatches?: (projectId: string, workspace: string, relativePath: string) => Promise<boolean>,
  ) {}
  private async read(id: unknown) {
    if (typeof id !== "string" || !hex.test(id)) throw new ConnectorError("invalidInput");
    return decode(await this.store.read(storageId(id)));
  }
  private async capability(record: StoredBinding) {
    const opened = await this.cipher.open(secretBinding(record), record.token);
    if (typeof opened.capability !== "string" || !hex.test(opened.capability)) throw new ConnectorError("unavailable");
    return opened.capability;
  }
  private async workspace(record: Pick<StoredBinding, "workspace" | "repository" | "projectId" | "relativePath">) {
    if (
      record.projectId &&
      (!record.relativePath ||
        !this.projectMatches ||
        !(await this.projectMatches(record.projectId, record.workspace, record.relativePath)))
    )
      throw new ConnectorError("forbidden");
    const workspace = await inspectGitWorkspace(record.workspace, this.allows);
    if (workspace.repository !== record.repository) throw new ConnectorError("workspaceOriginMismatch");
    return workspace;
  }
  private async serial<T>(id: string, work: () => Promise<T>) {
    if (this.active.has(id)) throw new ConnectorError("conflict");
    this.active.add(id);
    try {
      return await work();
    } finally {
      this.active.delete(id);
    }
  }
  async list(principal: ConnectorPrincipal) {
    admin(principal);
    return (await this.store.list(gitWorkspaceRecordKind, owner))
      .map(decode)
      .filter(({ record }) => !record.cleared)
      .map(({ record, row }) => view(record, row.revision));
  }
  async reusable(principal: ConnectorPrincipal, id: string) {
    admin(principal);
    const { record, row } = await this.read(id);
    if (record.revoked || record.cleared) throw new ConnectorError("conflict");
    const connection = await this.connectors.resolveByCapability(
      principal,
      record.connectorId,
      record.projectId ? "project-git-checkout" : "git-workspace",
    );
    const workspace = await this.workspace(record);
    if (
      bindingScope(connection.configuration.settings) !== record.scope ||
      (record.checkoutOnly ? workspace.included : !workspace.included || !(await managedInclude(workspace, id)))
    )
      throw new ConnectorError("conflict");
    return view(record, row.revision);
  }
  async inspect(principal: ConnectorPrincipal, path: unknown) {
    admin(principal);
    const workspace = await inspectGitWorkspace(path, this.allows);
    return { workspace: workspace.directory, repository: workspace.repository };
  }
  async bind(
    principal: ConnectorPrincipal,
    input: unknown,
    project?: { id: string; relativePath: string; checkoutOnly?: boolean },
  ) {
    admin(principal);
    if (
      !isRecord(input) ||
      (project?.checkoutOnly && input.access !== "read") ||
      Object.keys(input).some((key) => !["connectorId", "workspace", "access"].includes(key)) ||
      typeof input.connectorId !== "string" ||
      (input.access !== "read" && input.access !== "read-write")
    )
      throw new ConnectorError("invalidInput");
    const workspace = await inspectGitWorkspace(input.workspace, this.allows);
    const id = hash(workspace.directory),
      access = input.access as GitWorkspaceAccess,
      connectorId = input.connectorId;
    return this.serial(id, async () => {
      const connection = await this.connectors.resolveByCapability(
        principal,
        connectorId,
        project ? "project-git-checkout" : "git-workspace",
      );
      if (project) gitTarget(connection.configuration.settings, workspace.repository);
      else if (connection.configuration.settings.repository !== workspace.repository)
        throw new ConnectorError("workspaceOriginMismatch");
      const existing = await this.store.read(storageId(id));
      if (workspace.included || (existing && !decode(existing).record.cleared)) throw new ConnectorError("conflict");
      const previousRevision = existing?.revision ?? null;
      const capability = randomBytes(32).toString("hex");
      const secretId = randomUUID();
      const record: StoredBinding = {
        id,
        secretId,
        connectorId,
        workspace: workspace.directory,
        ...(project ? { projectId: project.id, relativePath: project.relativePath } : {}),
        ...(project?.checkoutOnly ? { checkoutOnly: true as const } : {}),
        repository: workspace.repository,
        access,
        revoked: false,
        scope: bindingScope(connection.configuration.settings),
        token: await this.cipher.seal(secretBinding({ id, secretId }), { capability }),
      };
      const row: StoredRecord = {
        id: storageId(id),
        kind: gitWorkspaceRecordKind,
        owner,
        revision: (previousRevision ?? 0) + 1,
        data: JSON.stringify(record),
        updatedAt: Date.now(),
      };
      await this.store.transaction(async (tx) => {
        const current = await tx.get(row.id);
        if ((current?.revision ?? null) !== previousRevision || (current && !decode(current).record.cleared))
          throw new ConnectorError("conflict");
        await tx.put(row, previousRevision);
      });
      try {
        const current = await this.workspace(record);
        if (!record.checkoutOnly)
          await installGitWorkspaceConfig(current, id, this.config(view(record, row.revision), capability));
      } catch (error) {
        // Preserve the monotonic revision, even if installation was interrupted. No usable
        // credential is issued while cleanup is pending.
        let cleared = false;
        try {
          if (!record.checkoutOnly)
            await uninstallGitWorkspaceConfig(await inspectGitWorkspaceConfig(record.workspace, this.allows), id);
          cleared = true;
        } catch {}
        const failed: StoredBinding = { ...record, revoked: true, ...(cleared ? { cleared: true as const } : {}) };
        await this.store.transaction(async (tx) => {
          const current = await tx.get(row.id);
          if (current?.revision === row.revision)
            await tx.put(
              { ...row, revision: row.revision + 1, data: JSON.stringify(failed), updatedAt: Date.now() },
              row.revision,
            );
        });
        throw error;
      }
      return view(record, row.revision);
    });
  }
  async remove(principal: ConnectorPrincipal, id: unknown, revision: unknown) {
    admin(principal);
    if (typeof id !== "string" || !hex.test(id) || !Number.isSafeInteger(revision) || Number(revision) < 1)
      throw new ConnectorError("invalidInput");
    return this.serial(id, async () => {
      const { record, row } = await this.read(id);
      if (row.revision !== revision) throw new ConnectorError("conflict");
      if (record.cleared) throw new ConnectorError("notFound");
      // Revoke before touching the checkout. If cleanup fails, the tombstone remains retryable,
      // and no transport ever supplies the upstream credential.
      const updated: StoredBinding = { ...record, revoked: true };
      const revoked = record.revoked
        ? row
        : { ...row, revision: row.revision + 1, data: JSON.stringify(updated), updatedAt: Date.now() };
      if (!record.revoked)
        await this.store.transaction(async (tx) => {
          const current = await tx.get(row.id);
          if (current?.revision !== row.revision) throw new ConnectorError("conflict");
          await tx.put(revoked, row.revision);
        });
      try {
        if (!record.checkoutOnly)
          await uninstallGitWorkspaceConfig(await inspectGitWorkspaceConfig(record.workspace, this.allows), id);
      } catch {
        return { removed: false, binding: view(updated, revoked.revision) };
      }
      await this.store.transaction(async (tx) => {
        const current = await tx.get(row.id);
        if (current?.revision !== revoked.revision) throw new ConnectorError("conflict");
        await tx.put(
          {
            ...revoked,
            revision: revoked.revision + 1,
            data: JSON.stringify({ ...updated, cleared: true }),
            updatedAt: Date.now(),
          },
          revoked.revision,
        );
      });
      return { removed: true };
    });
  }
  /** Called after a restart only for previously approved checkouts; never discovers or grants extra directories. */
  async reconcile() {
    for (const record of await this.store.list(gitWorkspaceRecordKind, owner)) {
      try {
        const { row, record: binding } = decode(record);
        if (binding.revoked || binding.checkoutOnly) continue;
        const workspace = await this.workspace(binding);
        await installGitWorkspaceConfig(
          workspace,
          binding.id,
          this.config(view(binding, row.revision), await this.capability(binding)),
        );
      } catch {
        /* Invalid/missing checkouts stay unavailable instead of changing their trust. */
      }
    }
  }
  async resolve(
    id: unknown,
    supplied: unknown,
    method: "ssh" | "https",
    operation: "git-upload-pack" | "git-receive-pack",
  ) {
    if (typeof supplied !== "string" || !hex.test(supplied)) throw new ConnectorError("forbidden");
    const { record } = await this.read(id);
    if (
      record.checkoutOnly ||
      record.revoked ||
      (operation === "git-receive-pack" && record.access !== "read-write") ||
      parseGitEndpoint(record.repository).method !== method
    )
      throw new ConnectorError("forbidden");
    if (!timingSafeEqual(Buffer.from(await this.capability(record), "hex"), Buffer.from(supplied, "hex")))
      throw new ConnectorError("forbidden");
    const workspace = await this.workspace(record);
    if (!workspace.included || !(await managedInclude(workspace, record.id))) throw new ConnectorError("forbidden");
    const connection = await this.connectors.resolveByCapability(
      { owner, administrator: true },
      record.connectorId,
      record.projectId ? "project-git-checkout" : "git-workspace",
    );
    if (bindingScope(connection.configuration.settings) !== record.scope) throw new ConnectorError("forbidden");
    return {
      ...connection,
      configuration: {
        ...connection.configuration,
        settings: gitTarget(connection.configuration.settings, record.repository),
      },
    };
  }
}
