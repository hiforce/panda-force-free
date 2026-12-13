import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import type { RemoteConnection, RemoteProjectView } from "../../shared/workspace-tools/remote.js";
import { RemoteError } from "./errors.js";
import { connectionId } from "../connections/validation.js";
import { runRemoteCommand } from "./command.js";

interface RemoteRegistry {
  list(owner: string): RemoteConnection[];
  detail(owner: string, id: string): RemoteConnection;
  connection(owner: string, id: string): Promise<{ profile: RemoteConnection; secret: Record<string, unknown> }>;
}

function uuid(value: unknown) {
  try {
    return connectionId(value);
  } catch {
    throw new RemoteError("invalidInput");
  }
}
export const projectTables = `
CREATE TABLE IF NOT EXISTS remote_grants(
 owner TEXT, project TEXT, host TEXT, version INTEGER, grantId TEXT,
 PRIMARY KEY(owner,project,host));
CREATE TABLE IF NOT EXISTS remote_audit(
 owner TEXT, project TEXT, operation TEXT, time INTEGER, target TEXT, event TEXT, digest TEXT, exitCode INTEGER,
 PRIMARY KEY(owner,operation));
CREATE INDEX IF NOT EXISTS remote_audit_recent ON remote_audit(owner,project,time);
CREATE TRIGGER IF NOT EXISTS remote_grant_update AFTER UPDATE ON remote_connections
BEGIN DELETE FROM remote_grants WHERE owner=OLD.owner AND host=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS remote_grant_delete AFTER DELETE ON remote_connections
BEGIN DELETE FROM remote_grants WHERE owner=OLD.owner AND host=OLD.id; END;`;

export class ProjectRemote {
  private active = new Map<string, { owner: string; host: string; project: string; request: AbortController }>();
  constructor(
    private registry: RemoteRegistry,
    private database: () => Database,
  ) {}
  stop(owner?: string, host?: string, project?: string) {
    for (const entry of this.active.values())
      if (
        (!owner || entry.owner === owner) &&
        (!host || entry.host === host) &&
        (!project || entry.project === project)
      )
        entry.request.abort();
  }
  async handle(
    owner: string,
    project: string,
    projectName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    const db = this.database();
    const grant = (host: string, version: number) =>
      db
        .query<{ grantId: string }, [string, string, string, number]>(
          "SELECT grantId FROM remote_grants WHERE owner=? AND project=? AND host=? AND version=?",
        )
        .get(owner, project, host, version)?.grantId;
    const view = (): RemoteProjectView => ({
      projectName,
      items: this.registry.list(owner).map((item) => ({ ...item, grant: grant(item.id, item.version) })),
      audit: db
        .query<RemoteProjectView["audit"][number], [string, string]>(
          "SELECT time,target,event,digest,exitCode FROM remote_audit WHERE owner=? AND project=? ORDER BY time DESC,rowid DESC LIMIT 20",
        )
        .all(owner, project),
    });
    if (input.action === "list") return view();
    const id = uuid(input.id),
      operation = uuid(input.operation);
    const profile = this.registry.detail(owner, id);
    if (profile.version !== input.version) throw new RemoteError("conflict");
    const target = profile.username + "@" + profile.host + ":" + profile.port;
    const audit = (event: string, digest = "") => {
      const result = db
        .query("INSERT OR IGNORE INTO remote_audit VALUES(?,?,?,?,?,?,?,NULL)")
        .run(owner, project, operation, Date.now(), target, event, digest);
      if (!result.changes) throw new RemoteError("conflict");
    };
    const check = () => {
      if (!input.grant || grant(id, profile.version) !== input.grant) throw new RemoteError("denied");
    };
    if (input.action === "grant" || input.action === "revoke") {
      db.transaction(() => {
        if (this.registry.detail(owner, id).version !== profile.version) throw new RemoteError("conflict");
        if (input.action === "grant") {
          if (grant(id, profile.version)) throw new RemoteError("conflict");
          db.query("INSERT INTO remote_grants VALUES(?,?,?,?,?)").run(
            owner,
            project,
            id,
            profile.version,
            randomUUID(),
          );
          audit("grant");
        } else {
          check();
          db.query("DELETE FROM remote_grants WHERE owner=? AND project=? AND host=?").run(owner, project, id);
          audit("revoke");
        }
      }).immediate();
      if (input.action === "revoke") this.stop(owner, id, project);
      return view();
    }
    const command = input.command;
    if (
      input.action !== "run" ||
      input.confirmed !== true ||
      typeof command !== "string" ||
      !command.trim() ||
      Buffer.byteLength(command) > 8192 ||
      /[\p{Cf}\p{Zl}\p{Zp}]/u.test(command) ||
      /\p{Cc}/u.test(command.replace(/[\n\t]/g, ""))
    )
      throw new RemoteError("invalidInput");
    check();
    if (
      this.active.size >= 8 ||
      this.active.has(operation) ||
      [...this.active.values()].some((e) => e.owner === owner && e.host === id)
    )
      throw new RemoteError("limit");
    audit("started", createHash("sha256").update(command).digest("hex"));
    const request = new AbortController();
    this.active.set(operation, { owner, host: id, project, request });
    let code: number | null = null;
    try {
      const current = await this.registry.connection(owner, id);
      if (current.profile.version !== profile.version) throw new RemoteError("conflict");
      check();
      const output = await runRemoteCommand(
        profile,
        current.secret,
        command,
        AbortSignal.any([signal, request.signal]),
        check,
      );
      code = output.exitCode;
      return output;
    } finally {
      this.active.delete(operation);
      db.query("UPDATE remote_audit SET event=?,exitCode=? WHERE owner=? AND operation=?").run(
        code === null ? "interrupted" : "executed",
        code,
        owner,
        operation,
      );
    }
  }
}
