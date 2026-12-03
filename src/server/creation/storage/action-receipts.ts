import type { Database } from "bun:sqlite";
import type { StorageValue } from "../../../shared/storage/session.js";
import { CreationError } from "../contracts.js";
import type { MySQLCreationContext } from "./mysql-context.js";

interface CreationActionReceipt {
  owner: string;
  request: string;
}

export interface CreationActions {
  action(id: string): StorageValue<CreationActionReceipt | null | undefined>;
  remember(owner: string, taskId: string, id: string, request: string, now: number): StorageValue<unknown>;
}

export function matchesCreationAction(
  receipt: CreationActionReceipt | null | undefined,
  owner: string,
  request: () => string,
) {
  if (!receipt) return false;
  if (receipt.owner !== owner) throw new CreationError("notFound");
  if (receipt.request !== request()) throw new CreationError("conflict");
  return true;
}

export function sqliteCreationActions(db: Database): CreationActions {
  return {
    action: (id) =>
      db.query<CreationActionReceipt, [string]>("SELECT owner,request FROM creation_actions WHERE id=?").get(id),
    remember: (owner, taskId, id, request, now) =>
      db
        .query("INSERT INTO creation_actions(id,owner,taskId,request,createdAt) VALUES(?,?,?,?,?)")
        .run(id, owner, taskId, request, now),
  };
}

export function mysqlCreationActions(context: MySQLCreationContext): CreationActions {
  return {
    action: async (id) => {
      const [row] =
        await context.sql`SELECT owner,request FROM panda_force_creation_actions WHERE namespace=${context.namespace} AND id=${id}`;
      return row;
    },
    remember: (owner, taskId, id, request, now) =>
      context.sql`INSERT INTO panda_force_creation_actions(namespace,id,owner,taskId,request,createdAt) VALUES(${context.namespace},${id},${owner},${taskId},${request},${now})`,
  };
}
