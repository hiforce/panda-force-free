import { Database } from "bun:sqlite";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../../../shared/cli/contracts.js";
import type { CliCredentialStore } from "./ports.js";
import { credentialPair, checkGrantOwner, credentialError, serializeCliProjects } from "./records.js";
export function openCliCredentialStore(path: string): { store: CliCredentialStore; close(): void } {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (!lstatSync(dirname(path)).isDirectory() || lstatSync(dirname(path)).isSymbolicLink())
      throw new CliError("unavailable", 503);
    for (const file of [path, path + "-wal", path + "-shm"]) {
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.isSymbolicLink())) throw new CliError("unavailable", 503);
    }
  }
  const db = new Database(path, { create: true, strict: true });
  try {
    if (path !== ":memory:") chmodSync(path, 0o600);
    db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;");
    db.transaction(() => {
      const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      if (version > 1) throw new CliError("unavailable", 503);
      if (!version)
        db.exec(`
        CREATE TABLE cli_clients(id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('codex','claude','cli')), createdAt INTEGER NOT NULL, revokedAt INTEGER);
        CREATE TABLE cli_keys(keyId TEXT PRIMARY KEY, clientId TEXT NOT NULL UNIQUE REFERENCES cli_clients(id), owner TEXT NOT NULL, digest TEXT NOT NULL, projects TEXT NOT NULL, capabilities TEXT NOT NULL, expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, revokedAt INTEGER, lastUsedAt INTEGER);
        CREATE INDEX cli_clients_owner ON cli_clients(owner,createdAt);
        PRAGMA user_version=1;
      `);
    }).immediate();
    const projection =
      "SELECT c.id cId,c.owner cOwner,c.name cName,c.kind cKind,c.createdAt cCreatedAt,c.revokedAt cRevokedAt,k.* FROM cli_keys k LEFT JOIN cli_clients c ON c.id=k.clientId";
    const pair = (row: Record<string, unknown>) => credentialPair(row, Number);
    function protect<T>(work: () => T) {
      try {
        return work();
      } catch (error) {
        throw credentialError(error);
      }
    }
    const store: CliCredentialStore = {
      issue: (client, credential) =>
        protect(() =>
          db
            .transaction(() => {
              checkGrantOwner(client, credential);
              if (
                db
                  .query<{ n: number }, [string, number]>(
                    "SELECT count(*) AS n FROM cli_clients c JOIN cli_keys k ON k.clientId=c.id WHERE c.owner=? AND c.revokedAt IS NULL AND k.revokedAt IS NULL AND k.expiresAt>?",
                  )
                  .get(client.owner, credential.createdAt)!.n >= 100
              )
                throw new CliError("limit", 429);
              db.query("INSERT INTO cli_clients VALUES(?,?,?,?,?,?)").run(
                client.id,
                client.owner,
                client.name,
                client.kind,
                client.createdAt,
                client.revokedAt,
              );
              db.query("INSERT INTO cli_keys VALUES(?,?,?,?,?,?,?,?,?,?)").run(
                credential.keyId,
                credential.clientId,
                credential.owner,
                credential.digest,
                serializeCliProjects(credential),
                JSON.stringify(credential.capabilities),
                credential.expiresAt,
                credential.createdAt,
                credential.revokedAt,
                credential.lastUsedAt,
              );
            })
            .immediate(),
        ),
      find: (id) =>
        protect(() => {
          const row = db.query<Record<string, unknown>, [string]>(projection + " WHERE k.keyId=?").get(id);
          return row ? pair(row) : null;
        }),
      list: (owner) =>
        protect(() =>
          db
            .query<Record<string, unknown>, [string]>(projection + " WHERE k.owner=? ORDER BY k.createdAt DESC,k.keyId")
            .all(owner)
            .map(pair),
        ),
      touch: (id, now) =>
        protect(() => {
          db.query("UPDATE cli_keys SET lastUsedAt=? WHERE keyId=? AND (lastUsedAt IS NULL OR lastUsedAt<?)").run(
            now,
            id,
            now - 60000,
          );
        }),
      revoke: (owner, clientId, now) =>
        protect(() =>
          db
            .transaction(() => {
              if (
                !db
                  .query("UPDATE cli_clients SET revokedAt=coalesce(revokedAt,?) WHERE id=? AND owner=?")
                  .run(now, clientId, owner).changes
              )
                throw new CliError("notFound", 404);
              db.query("UPDATE cli_keys SET revokedAt=coalesce(revokedAt,?) WHERE clientId=? AND owner=?").run(
                now,
                clientId,
                owner,
              );
            })
            .immediate(),
        ),
    };
    return { store, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
