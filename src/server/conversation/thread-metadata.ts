import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isRecord } from "../../shared/records.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { nativeThread, type NativeThread } from "../protocol/native.js";
import { resolveSafeRegularFile } from "../security/path-utils.js";

const THREAD_METADATA_LIMIT = 1000;
const METADATA_SCAN_PAGES = 10;

type ThreadMetadata = Pick<NativeThread, "id" | "path" | "cwd" | "canAcceptDirectInput"> & Record<string, unknown>;

function threadNotFound() {
  return new Error("Thread not found; refresh the session list");
}

/** Tracks native catalog metadata and the rollout path independently of history page lifetimes. */
export class ThreadMetadataRegistry {
  private readonly paths = new Map<string, string>();
  private readonly metadata = new Map<string, ThreadMetadata>();
  private rootRevision = 0;

  constructor(
    private readonly request: RpcRequest,
    private readonly sharedMode: boolean,
    private sessionsRoot: string,
  ) {}

  get root() {
    return this.sessionsRoot;
  }

  get revision() {
    return this.rootRevision;
  }

  setRoot(root: string) {
    if (root === this.sessionsRoot) return false;
    this.sessionsRoot = root;
    this.rootRevision++;
    this.paths.clear();
    this.metadata.clear();
    return true;
  }

  assertCurrent(revision: number) {
    if (revision !== this.rootRevision) throw threadNotFound();
  }

  recordStatus(threadId: string, status: unknown) {
    const metadata = this.metadata.get(threadId);
    if (metadata && isRecord(status) && typeof status.type === "string")
      this.metadata.set(threadId, { ...metadata, status });
  }

  record(result: unknown, method?: string) {
    if (!isRecord(result)) return;
    this.recordThread(result.thread);
    if (method === "thread/list" && Array.isArray(result.data)) {
      for (const raw of result.data) this.recordThread(raw);
    }
  }

  private recordThread(raw: unknown) {
    if (!isRecord(raw) || typeof raw.id !== "string") return;
    const { turns: omitted, history: omittedHistory, ...summary } = raw;
    const thread = nativeThread(summary)!;
    const { turns: skippedTurns, ...metadata } = thread;
    if (typeof metadata.path === "string") this.paths.set(metadata.id, metadata.path);
    this.metadata.set(metadata.id, metadata);
    if (this.metadata.size > THREAD_METADATA_LIMIT) this.metadata.delete(this.metadata.keys().next().value!);
  }

  async get(threadId: string) {
    const cached = this.metadata.get(threadId);
    if (cached) return cached;
    const revision = this.revision;
    let cursor: string | null = null;
    for (let page = 0; page < METADATA_SCAN_PAGES; page++) {
      const result = await this.request("thread/list", {
        limit: 100,
        sortKey: "recency_at",
        sortDirection: "desc",
        useStateDbOnly: true,
        ...(cursor ? { cursor } : {}),
      });
      this.assertCurrent(revision);
      this.record(result, "thread/list");
      const cached = this.metadata.get(threadId);
      if (cached) return cached;
      cursor = isRecord(result) && typeof result.nextCursor === "string" ? result.nextCursor : null;
      if (!cursor) break;
    }
    if (this.sharedMode) {
      const result = await this.request("thread/read", { threadId, includeTurns: false });
      this.assertCurrent(revision);
      if (isRecord(result) && isRecord(result.thread) && result.thread.id === threadId) {
        this.record(result);
        const metadata = this.metadata.get(threadId);
        if (metadata) return metadata;
      }
    }
    throw threadNotFound();
  }

  safeRolloutPath(threadId: string) {
    const path = this.paths.get(threadId);
    if (!path) return null;
    const child = relative(this.root, resolve(path));
    return child && !child.startsWith("..") ? resolveSafeRegularFile(this.root, child) : null;
  }

  fingerprint(threadId: string) {
    try {
      const path = this.safeRolloutPath(threadId);
      if (!path) return null;
      const stat = statSync(path);
      return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
      return null;
    }
  }

  hasRolloutPath(threadId: string) {
    return Boolean(this.paths.get(threadId));
  }
}
