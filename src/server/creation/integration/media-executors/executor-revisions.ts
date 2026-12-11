import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  isExecutorKind,
  type CreationMediaExecutor,
  type ExecutorKind,
} from "../../../../shared/creation/media-executors.js";
import { isRecord } from "../../../../shared/records.js";
import { FilePackageContent } from "../../../packages/content-store.js";
import type { SecretEnvelope } from "../../../security/crypto/contracts.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import { creationInteger, creationRecord, creationText, creationUuid } from "../../validation.js";

export type StoredExecutor = Omit<
  CreationMediaExecutor,
  "model" | "credentialId" | "credentialUnavailable" | "versionUnavailable"
> & {
  enabled: boolean;
  baseUrl: string;
  envelope: SecretEnvelope;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function parseStored(value: unknown): StoredExecutor {
  const row = creationRecord(value, [
    "id",
    "name",
    "preset",
    "presetVersion",
    "kind",
    "revision",
    "status",
    "enabled",
    "baseUrl",
    "envelope",
  ]);
  if (
    !isExecutorKind(row.kind) ||
    (row.status !== "connected" && row.status !== "unverified") ||
    typeof row.enabled !== "boolean" ||
    !isRecord(row.envelope) ||
    row.envelope.version !== 1
  )
    throw new MediaExecutorError("invalidResult");
  return {
    id: creationUuid(row.id),
    name: creationText(row.name, 80),
    preset: creationText(row.preset, 64),
    presetVersion: creationInteger(row.presetVersion),
    kind: row.kind,
    revision: creationInteger(row.revision),
    status: row.status,
    enabled: row.enabled,
    baseUrl: creationText(row.baseUrl, 2048),
    envelope: {
      version: 1,
      keyId: creationText(row.envelope.keyId, 128),
      nonce: creationText(row.envelope.nonce, 128),
      tag: creationText(row.envelope.tag, 128),
      ciphertext: creationText(row.envelope.ciphertext, 32768),
    },
  };
}

/** Owns immutable revisions and rollback-compatible storage locations. */
export class MediaExecutorRevisions {
  private readonly storageRoot: string;
  private readonly configurationRoot: string;

  constructor(root: string) {
    this.storageRoot = join(root, "owners");
    // Older releases can still open the image/video store after a rollback.
    this.configurationRoot = join(root, "configuration-owners");
  }

  private directory(kind: ExecutorKind = "image") {
    return kind === "image" || kind === "video" ? this.storageRoot : this.configurationRoot;
  }

  count() {
    return [this.storageRoot, this.configurationRoot].reduce(
      (count, directory) => count + (existsSync(directory) ? readdirSync(directory).length : 0),
      0,
    );
  }

  private ownerRoot(owner: string, storageRoot: string) {
    return join(storageRoot, hash(creationText(owner, 200)));
  }

  private records(root: string) {
    return new FilePackageContent<StoredExecutor>(root, {
      maxBytes: 46000,
      encode: async (value) => Buffer.from(JSON.stringify(parseStored(value))),
      decode: async (value) => parseStored(JSON.parse(Buffer.from(value).toString("utf8"))),
      digest: (value) => hash(String(value.revision)),
    });
  }

  private confirmations(root: string, createDirectory: boolean, keyRevision?: number) {
    return new FilePackageContent<number>(
      join(root, "verified"),
      {
        maxBytes: 32,
        encode: async (revision) => Buffer.from(String(revision)),
        decode: async (bytes) => creationInteger(JSON.parse(Buffer.from(bytes).toString("utf8"))),
        digest: (revision) => hash(keyRevision === undefined ? String(revision) : revision + ":" + keyRevision),
      },
      { createDirectory },
    );
  }

  async isConfirmed(root: string, revision: number, keyRevision?: number) {
    return (
      (await this.confirmations(root, false, keyRevision)
        .read(hash(keyRevision === undefined ? String(revision) : revision + ":" + keyRevision))
        .catch(() => null)) === revision
    );
  }

  async recordConfirmation(root: string, revision: number, keyRevision?: number) {
    if (!(await this.isConfirmed(root, revision, keyRevision)))
      await this.confirmations(root, true, keyRevision).put(revision);
  }

  private async newestIn(owner: string, id: string, storageRoot: string) {
    const root = join(this.ownerRoot(owner, storageRoot), creationUuid(id));
    const files = await readdir(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const records = this.records(root);
    const revisions = await Promise.all(
      files.filter((name) => /^[a-f0-9]{64}\.json$/.test(name)).map((name) => records.read(name.slice(0, -5))),
    );
    if (revisions.some((value) => value.id !== id)) throw new MediaExecutorError("invalidResult");
    return {
      root,
      value: revisions.reduce<StoredExecutor | undefined>(
        (latest, current) => (!latest || current.revision > latest.revision ? current : latest),
        undefined,
      ),
    };
  }

  async revision(owner: string, id: string, revision: number) {
    const key = hash(String(creationInteger(revision)));
    const readIn = async (storageRoot: string) => {
      const root = join(this.ownerRoot(owner, storageRoot), creationUuid(id));
      const value = await this.records(root)
        .read(key)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
      if (value && (value.id !== id || value.revision !== revision)) throw new MediaExecutorError("invalidResult");
      return { root, value };
    };
    const [media, configuration] = await Promise.all([readIn(this.storageRoot), readIn(this.configurationRoot)]);
    if (media.value && configuration.value) throw new MediaExecutorError("invalidResult");
    return media.value ? media : configuration;
  }

  async newest(owner: string, id: string, kind?: ExecutorKind) {
    const preferred = this.directory(kind);
    const [media, configuration] = await Promise.all([
      this.newestIn(owner, id, this.storageRoot),
      this.newestIn(owner, id, this.configurationRoot),
    ]);
    if (media.value && configuration.value) throw new MediaExecutorError("invalidResult");
    if (media.value || configuration.value) return media.value ? media : configuration;
    return preferred === this.storageRoot ? media : configuration;
  }

  async reserveStore(owner: string, id: string, kind: ExecutorKind) {
    const preferred = this.directory(kind);
    const digest = hash("executor-store");
    const store = preferred === this.storageRoot ? "media" : "configuration";
    const receipts = new FilePackageContent<typeof store>(join(this.ownerRoot(owner, this.storageRoot), id, "store"), {
      maxBytes: 16,
      encode: async (value) => Buffer.from(value),
      decode: async (bytes) => {
        const value = Buffer.from(bytes).toString("utf8");
        if (value !== "media" && value !== "configuration") throw new MediaExecutorError("invalidResult");
        return value;
      },
      digest: () => digest,
    });
    if (!(await receipts.insert(store)) && (await receipts.read(digest)) !== store)
      throw new MediaExecutorError("conflict");
  }

  async append(root: string, value: StoredExecutor) {
    if (!(await this.records(root).insert(value))) throw new MediaExecutorError("conflict");
  }

  async list(owner: string) {
    const groups = await Promise.all(
      [this.storageRoot, this.configurationRoot].map(async (directory) => {
        const items = await readdir(this.ownerRoot(owner, directory), { withFileTypes: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
          },
        );
        return Promise.all(
          items.filter((item) => item.isDirectory()).map((item) => this.newestIn(owner, item.name, directory)),
        );
      }),
    );
    return groups.flat();
  }
}
