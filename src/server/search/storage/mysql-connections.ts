import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import { join } from "node:path";
import { CredentialCipher } from "../../security/crypto/cipher.js";
import { initializableCredentialKey } from "../../security/crypto/file-key.js";
import { SearchConnectionProfiles } from "../connection-profiles.js";
import type { SearchConnection, KnowledgeConnection } from "../connection.js";

/** MySQL keeps reads, writes and key establishment on the same module fence. */
export class MySQLSearchConnections extends SearchConnectionProfiles<"async"> {
  constructor(
    private readonly db: MySQLMetadataContext,
    connections: SearchConnection[],
    root: string,
    knowledge: KnowledgeConnection[] = [],
  ) {
    const key = initializableCredentialKey(join(root, "config", "search-key"), async () =>
      Number((await db.one<{ n: number }>("SELECT COUNT(*) n FROM panda_force_search_connections"))!.n),
    );
    const transactions = { transaction: <T>(work: () => T | Promise<T>) => db.atomic(async () => work()) };
    super(
      "async",
      {
        connections: () =>
          db.all<{ descriptor: string }>("SELECT descriptor FROM panda_force_search_connections ORDER BY id"),
        connection: (id) =>
          db.one<{ descriptor: string }>("SELECT descriptor FROM panda_force_search_connections WHERE id=?", [id]),
        credential: (id) =>
          db.one<{ envelope: string; binding: string }>(
            "SELECT envelope,binding FROM panda_force_search_connections WHERE id=?",
            [id],
          ),
        knowledge: () =>
          db.all<{ descriptor: string }>("SELECT descriptor FROM panda_force_search_knowledge ORDER BY id"),
        insertConnection: (id, descriptor, envelope, binding) =>
          db.execute("INSERT INTO panda_force_search_connections VALUES(?,?,?,?)", [id, descriptor, envelope, binding]),
        insertKnowledge: (id, descriptor) =>
          db.execute("INSERT INTO panda_force_search_knowledge VALUES(?,?)", [id, descriptor]),
      },
      new CredentialCipher(key),
      { connections, knowledge },
      {
        reads: transactions,
        writes: transactions,
      },
    );
  }

  override add(input: unknown) {
    return this.db.atomic(() => super.add(input));
  }
}
