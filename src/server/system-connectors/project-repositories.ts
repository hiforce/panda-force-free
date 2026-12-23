import { repositoryKind as kind, repositoryKey as key, type LocalTrust } from "./project-key.js";
import { join } from "node:path";
import { lstat, realpath } from "node:fs/promises";
import type {
  GitWorkspaceBindingView,
  ProjectRepository,
  ProjectGitCheckoutJob,
} from "../../shared/connectors/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { ConnectorError } from "./errors.js";
import { inspectGitWorkspace } from "./git-workspace-config.js";
import { currentBranch } from "./project-pull.js";

type Entry = Omit<ProjectRepository, "local" | "branch" | "status" | "error"> & { localKey?: LocalTrust };
function entries(raw?: string): Entry[] {
  return raw ? JSON.parse(raw) : [];
}
export function fromBinding(b: GitWorkspaceBindingView): Entry {
  return {
    id: b.id,
    connectorId: b.connectorId,
    repository: b.repository,
    directoryName: b.relativePath!.slice(5),
    access: b.access,
  };
}
function sameTarget(a: Entry, b: Entry) {
  return (
    a.connectorId === b.connectorId &&
    a.repository === b.repository &&
    a.directoryName === b.directoryName &&
    a.access === b.access
  );
}
export async function register(
  tx: RecordTransaction,
  owner: string,
  project: string,
  input: Entry,
  jobKey: (id: string) => string,
) {
  const id = key(owner, project),
    row = await tx.get(id),
    items = entries(row?.data);
  const prior = items.find((r) => r.directoryName === input.directoryName);
  if (!prior && input.connectorId.startsWith("local-ssh:") && !input.localKey) throw new ConnectorError("forbidden");
  if (!prior && !input.operation) return;
  if (prior?.jobId) {
    const job = await tx.get(jobKey(prior.jobId));
    if (job && ["queued", "running"].includes(JSON.parse(job.data).status)) throw new ConnectorError("conflict");
  }
  if (prior && (!sameTarget(prior, input) || input.operation === "register")) throw new ConnectorError("conflict");
  if (!prior && items.length >= 128) throw new ConnectorError("conflict");
  if (prior) Object.assign(prior, input, { id: prior.id });
  else items.push(input);
  await tx.put(
    { id, owner, kind, revision: (row?.revision ?? 0) + 1, updatedAt: Date.now(), data: JSON.stringify(items) },
    row?.revision ?? null,
  );
}
async function inspect(
  entry: Entry,
  root: string | undefined,
  allows: (path: string) => boolean,
): Promise<ProjectRepository> {
  if (!root) return { ...entry, local: "missing" };
  const target = join(root, "code", entry.directoryName);
  try {
    if (
      !(await lstat(target).catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      }))
    )
      return { ...entry, local: "missing" };
    if ((await realpath(target)) !== target) throw new Error();
    const checkout = await inspectGitWorkspace(target, allows);
    if (checkout.repository !== entry.repository) throw new Error();
    return { ...entry, local: "ready", branch: await currentBranch(target) };
  } catch {
    return { ...entry, local: "conflict" };
  }
}
export async function repositoryList(
  store: RecordStore,
  owner: string,
  project: string,
  bindings: GitWorkspaceBindingView[],
  root: string | undefined,
  allows: (path: string) => boolean,
  jobKey: (id: string) => string,
) {
  const items = entries((await store.read(key(owner, project)))?.data);
  for (const binding of bindings) {
    const item = fromBinding(binding);
    if (!items.some((r) => r.directoryName === item.directoryName)) items.push(item);
  }
  const result: ProjectRepository[] = [];
  for (const item of items) {
    const { localKey: _trust, ...visible } = item;
    const view = await inspect(visible, root, allows);
    const row = item.jobId ? await store.read(jobKey(item.jobId)) : null;
    if (row?.owner === owner) {
      const job = JSON.parse(row.data) as ProjectGitCheckoutJob;
      if (job.projectId === project) {
        view.status = job.status;
        view.error = job.error;
      }
    }
    result.push(view);
  }
  return result;
}
export async function dropRegistration(store: RecordStore, owner: string, project: string, entry: ProjectRepository) {
  const id = key(owner, project);
  await store.transaction(async (tx) => {
    const row = await tx.get(id);
    if (!row) return;
    const items = entries(row.data),
      current = items.find((i) => i.id === entry.id);
    if (!current) return;
    if (current.jobId !== entry.jobId) throw new ConnectorError("conflict");
    await tx.put(
      {
        ...row,
        revision: row.revision + 1,
        updatedAt: Date.now(),
        data: JSON.stringify(items.filter((i) => i.id !== entry.id)),
      },
      row.revision,
    );
  });
}
