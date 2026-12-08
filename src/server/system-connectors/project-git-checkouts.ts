import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import type {
  ProjectGitCatalog,
  ProjectGitCheckoutJob,
  GitWorkspaceAccess,
} from "../../shared/connectors/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import { isRecord } from "../../shared/records.js";
import type { RecordStore, StoredRecord } from "../storage-records/contracts.js";
import type { SystemConnectorRegistry } from "./registry.js";
import type { ConnectorPrincipal } from "./ports.js";
import { GitWorkspaceBindings } from "./git-workspace-bindings.js";
import { GitEndpointPolicy, parseGitEndpoint } from "./git-settings.js";
import { withGitCredential } from "./git-adapter.js";
import { inspectGitWorkspace } from "./git-workspace-config.js";
import { ConnectorError, type ConnectorErrorCode } from "./errors.js";

const kind = "system-project-git-job";
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const folderPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const storageId = (id: string) => kind + ":" + id;
const digest = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");
const running = (status: string) => status === "running" || status === "queued";
interface StoredJob extends ProjectGitCheckoutJob {
  requestDigest: string;
  connectorScope: string;
  repository: string;
}
type ProjectRoot = (owner: string, project: string, prepare: boolean) => Promise<string | undefined>;

function publicJob(job: StoredJob): ProjectGitCheckoutJob {
  const { requestDigest: _digest, connectorScope: _scope, repository: _repository, ...view } = job;
  return view;
}
function decode(row: StoredRecord | null) {
  if (!row) throw new ConnectorError("notFound");
  try {
    const job = JSON.parse(row.data) as StoredJob;
    if (
      row.kind !== kind ||
      row.id !== storageId(job.id) ||
      !idPattern.test(job.id) ||
      typeof job.projectId !== "string" ||
      typeof job.connectorId !== "string" ||
      !folderPattern.test(job.directoryName) ||
      !["queued", "running", "complete", "failed"].includes(job.status) ||
      !["read", "read-write"].includes(job.access)
    )
      throw Error("Invalid project Git receipt");
    return { row, job };
  } catch {
    throw new ConnectorError("unavailable");
  }
}
function admin(principal: ConnectorPrincipal) {
  if (!principal.administrator || !principal.owner) throw new ConnectorError("forbidden");
}
function defaultFolder(repository: string) {
  const entry = basename(parseGitEndpoint(repository).path).replace(/\.git$/i, "");
  return folderPattern.test(entry) ? entry : "repository-" + digest(repository).slice(0, 16);
}
async function realDirectory(path: string) {
  if (
    resolve(path) !== path ||
    (await realpath(path).catch(() => undefined)) !== path ||
    !(await lstat(path)).isDirectory()
  )
    throw new ConnectorError("workspaceUnavailable");
}
async function codeRoot(root: string) {
  await realDirectory(root);
  const code = join(root, "code");
  try {
    await mkdir(code, { mode: 0o700 });
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error;
  }
  await realDirectory(code);
  return code;
}
async function runGit(args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  signal.throwIfAborted();
  const code = await new Promise<number | null>((done, reject) => {
    const child = spawn("git", args, { cwd, env, stdio: "ignore", detached: true });
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.once("error", (error) => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    child.once("close", (value) => {
      signal.removeEventListener("abort", stop);
      done(value);
    });
  });
  if (code !== 0 || signal.aborted) throw new ConnectorError("verificationFailed");
}
async function publishCheckout(stage: string, target: string) {
  // Reserve a previously nonexistent child directory. Rename only over this empty reservation.
  await mkdir(target, { mode: 0o700 }).catch(() => {
    throw new ConnectorError("conflict");
  });
  const reserved = await lstat(target);
  try {
    const current = await lstat(target);
    if (
      current.ino !== reserved.ino ||
      current.dev !== reserved.dev ||
      !current.isDirectory() ||
      (await realpath(target)) !== target
    )
      throw new ConnectorError("conflict");
    await rename(stage, target);
  } catch (error) {
    const current = await lstat(target).catch(() => null);
    if (current?.ino === reserved.ino && current.dev === reserved.dev) await rmdir(target).catch(() => {});
    throw error;
  }
}

/** Explicit project-scoped checkout jobs never expose credentials to conversations or rewrite existing source. */
export class ProjectGitCheckouts {
  private readonly active = new Map<string, { controller: AbortController; task: Promise<void> }>();
  private readonly destinations = new Set<string>();
  private closing = false;
  constructor(
    private readonly store: RecordStore,
    private readonly registry: SystemConnectorRegistry,
    private readonly bindings: GitWorkspaceBindings,
    private readonly available: () => boolean,
    private readonly project: ProjectRoot,
    private readonly allows: (path: string) => boolean,
    private readonly policy: GitEndpointPolicy,
  ) {}
  async recover() {
    for (const row of await this.store.list(kind)) {
      const { job } = decode(row);
      if (running(job.status)) await this.change(row, job, "failed", "unavailable");
    }
  }
  private async change(
    row: StoredRecord,
    job: StoredJob,
    status: StoredJob["status"],
    error?: string,
    binding?: ProjectGitCheckoutJob["binding"],
  ) {
    const next = { ...job, status, ...(error ? { error } : {}), ...(binding ? { binding } : {}) };
    const record = { ...row, revision: row.revision + 1, data: JSON.stringify(next), updatedAt: Date.now() };
    await this.store.transaction(async (tx) => {
      if ((await tx.get(row.id))?.revision !== row.revision) throw new ConnectorError("conflict");
      await tx.put(record, row.revision);
    });
    return { row: record, job: next };
  }
  private async checkProject(principal: ConnectorPrincipal, projectId: string, prepare = false) {
    admin(principal);
    if (!projectId || projectId === "personal" || projectId.length > 128 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(projectId))
      throw new ConnectorError("invalidInput");
    try {
      const path = await this.project(principal.owner, projectId, prepare);
      if (path && !this.allows(path)) throw new ConnectorError("forbidden");
      return path;
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError("forbidden");
    }
  }
  async catalog(principal: ConnectorPrincipal, projectId: string): Promise<ProjectGitCatalog> {
    await this.checkProject(principal, projectId);
    const catalog = await this.registry.catalog(principal);
    const types = new Set(
      catalog.types.filter((type) => type.actions?.includes("checkout-project-code")).map((type) => type.id),
    );
    const connectors = catalog.connections
      .filter((item) => types.has(item.typeId) && item.enabled && item.verification === "verified")
      .map((item) => ({
        id: item.id,
        name: item.name,
        repository: item.settings.repository!,
        directoryName: defaultFolder(item.settings.repository!),
      }));
    return {
      projectId,
      available: this.available(),
      connectors,
      checkouts: (await this.bindings.list(principal)).filter((item) => item.projectId === projectId),
    };
  }
  async start(principal: ConnectorPrincipal, projectId: string, input: unknown) {
    await this.checkProject(principal, projectId);
    if (
      !isRecord(input) ||
      Object.keys(input).some((key) => !["id", "connectorId", "directoryName", "access"].includes(key)) ||
      typeof input.id !== "string" ||
      !idPattern.test(input.id) ||
      typeof input.connectorId !== "string" ||
      (input.access !== "read" && input.access !== "read-write") ||
      (input.directoryName !== undefined &&
        (typeof input.directoryName !== "string" || !folderPattern.test(input.directoryName)))
    )
      throw new ConnectorError("invalidInput");
    const { id, connectorId, access } = input as { id: string; connectorId: string; access: GitWorkspaceAccess };
    const requestDigest = digest([projectId, connectorId, input.directoryName ?? null, access]);
    const existing = await this.store.read(storageId(id));
    if (existing) {
      const { job } = decode(existing);
      if (existing.owner !== principal.owner || job.requestDigest !== requestDigest)
        throw new ConnectorError("conflict");
      return publicJob(job);
    }
    if (!this.available() || this.closing || this.active.size >= 4) throw new ConnectorError("unavailable");
    const connection = await this.registry.resolveForUse(principal, connectorId, "git-repository");
    const repository = connection.configuration.settings.repository!;
    const directoryName = typeof input.directoryName === "string" ? input.directoryName : defaultFolder(repository);
    const targetKey = projectId + "\0" + directoryName;
    if (this.destinations.has(targetKey)) throw new ConnectorError("conflict");
    if (this.destinations.size >= 4) throw new ConnectorError("unavailable");
    this.destinations.add(targetKey);
    const job: StoredJob = {
      id,
      projectId,
      connectorId,
      directoryName,
      access,
      status: "queued",
      requestDigest,
      connectorScope: digest(connection.configuration.settings),
      repository,
    };
    const row: StoredRecord = {
      id: storageId(id),
      kind,
      owner: principal.owner,
      revision: 1,
      data: JSON.stringify(job),
      updatedAt: Date.now(),
    };
    try {
      await this.store.transaction(async (tx) => {
        if (await tx.get(row.id)) throw new ConnectorError("conflict");
        await tx.put(row, null);
      });
    } catch (error) {
      this.destinations.delete(targetKey);
      throw error;
    }
    const controller = new AbortController();
    const task = this.execute(principal, row, job, controller.signal).finally(() => {
      this.active.delete(id);
      this.destinations.delete(targetKey);
    });
    this.active.set(id, { controller, task });
    return publicJob(job);
  }
  async status(principal: ConnectorPrincipal, projectId: string, id: string) {
    await this.checkProject(principal, projectId);
    if (!idPattern.test(id)) throw new ConnectorError("invalidInput");
    const { row, job } = decode(await this.store.read(storageId(id)));
    if (row.owner !== principal.owner || job.projectId !== projectId) throw new ConnectorError("notFound");
    return publicJob(job);
  }
  async remove(principal: ConnectorPrincipal, projectId: string, id: string, revision: unknown) {
    await this.checkProject(principal, projectId);
    if (!(await this.bindings.list(principal)).some((binding) => binding.id === id && binding.projectId === projectId))
      throw new ConnectorError("notFound");
    return this.bindings.remove(principal, id, revision);
  }
  private async execute(
    principal: ConnectorPrincipal,
    initialRow: StoredRecord,
    initialJob: StoredJob,
    signal: AbortSignal,
  ) {
    let row = initialRow,
      job = initialJob,
      stage: string | undefined;
    try {
      ({ row, job } = await this.change(row, job, "running"));
      const root = await this.checkProject(principal, job.projectId, true);
      if (!root) throw new ConnectorError("workspaceUnavailable");
      const code = await codeRoot(root);
      const target = join(code, job.directoryName),
        relativePath = "code/" + job.directoryName;
      if (!this.allows(code)) throw new ConnectorError("forbidden");
      const connection = await this.registry.resolveForUse(principal, job.connectorId, "git-repository");
      if (digest(connection.configuration.settings) !== job.connectorScope) throw new ConnectorError("conflict");
      const present = await lstat(target).catch((error) => {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      });
      if (!present) {
        stage = await mkdtemp(join(code, ".panda-git-checkout-"));
        const destination = stage;
        const transferSignal = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)]);
        await withGitCredential(this.policy, connection.configuration.settings, connection.credentials, (invocation) =>
          runGit(
            [
              "-c",
              "credential.helper=",
              "-c",
              "http.followRedirects=false",
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "protocol.file.allow=never",
              "-c",
              "protocol.ext.allow=never",
              "clone",
              "--no-recurse-submodules",
              "--origin",
              "origin",
              "--",
              invocation.repository,
              destination,
            ],
            invocation.directory,
            invocation.env,
            transferSignal,
          ),
        );
        // The relay can change the transport URL; the checkout records the original approved origin.
        await runGit(
          ["config", "--file", join(stage, ".git/config"), "--no-includes", "remote.origin.url", job.repository],
          stage,
          { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
          signal,
        );
        await inspectGitWorkspace(stage, this.allows);
        await realDirectory(code);
        if ((await this.checkProject(principal, job.projectId, true)) !== root) throw new ConnectorError("conflict");
        await publishCheckout(stage, target);
        stage = undefined;
      }
      const checkout = await inspectGitWorkspace(target, this.allows);
      if (checkout.repository !== job.repository) throw new ConnectorError("workspaceOriginMismatch");
      signal.throwIfAborted();
      const current = await this.registry.resolveForUse(principal, job.connectorId, "git-repository");
      if (digest(current.configuration.settings) !== job.connectorScope) throw new ConnectorError("conflict");
      const existing = (await this.bindings.list(principal)).find((binding) => binding.workspace === target);
      const binding = existing
        ? existing.projectId === job.projectId &&
          existing.connectorId === job.connectorId &&
          existing.access === job.access &&
          !existing.revoked
          ? await this.bindings.reusable(principal, existing.id)
          : null
        : await this.bindings.bind(
            principal,
            { connectorId: job.connectorId, workspace: target, access: job.access },
            { id: job.projectId, relativePath },
          );
      if (!binding) throw new ConnectorError("conflict");
      await this.change(row, job, "complete", undefined, binding);
    } catch (error) {
      const code: ConnectorErrorCode = error instanceof ConnectorError ? error.code : "unavailable";
      await this.change(row, job, "failed", code).catch(() => {});
    } finally {
      // Only our unique staging directory is disposable, never a user checkout.
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
  async close() {
    this.closing = true;
    for (const value of this.active.values()) value.controller.abort();
    await Promise.allSettled([...this.active.values()].map((value) => value.task));
  }
}
