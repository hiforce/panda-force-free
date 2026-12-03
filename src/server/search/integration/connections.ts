import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { CredentialCipher } from "../../security/crypto/cipher.js";
import { connectionKey } from "../../connections/integration/key-provider.js";
import { SearchConnectionProfiles } from "../connection-profiles.js";
import type { SearchConnection, KnowledgeConnection } from "../connection.js";

/** SQLite preserves direct results and reserves the write lock for admission and insertion. */
export class SearchConnections extends SearchConnectionProfiles<"sync"> {
  constructor(db: Database, connections: SearchConnection[], root: string, knowledge: KnowledgeConnection[] = []) {
    const count = () => Number(db.query<{ n: number }, []>("SELECT count(*) n FROM search_connections").get()!.n);
    const key = connectionKey(root, { count }, { PANDA_FORCE_CONNECTION_KEY_FILE: join(root, "config", "search-key") });
    super(
      "sync",
      {
        connections: () =>
          db.query<{ descriptor: string }, []>("SELECT descriptor FROM search_connections ORDER BY id").all(),
        connection: (id) =>
          db.query<{ descriptor: string }, [string]>("SELECT descriptor FROM search_connections WHERE id=?").get(id),
        credential: (id) =>
          db
            .query<{ envelope: string; binding: string }, [string]>(
              "SELECT envelope,binding FROM search_connections WHERE id=?",
            )
            .get(id),
        knowledge: () =>
          db.query<{ descriptor: string }, []>("SELECT descriptor FROM search_knowledge ORDER BY id").all(),
        insertConnection: (id, descriptor, envelope, binding) =>
          db.query("INSERT INTO search_connections VALUES(?,?,?,?)").run(id, descriptor, envelope, binding),
        insertKnowledge: (id, descriptor) => db.query("INSERT INTO search_knowledge VALUES(?,?)").run(id, descriptor),
      },
      new CredentialCipher(key.provider),
      { connections, knowledge },
      {
        reads: { transaction: (work) => work() },
        writes: { transaction: (work) => db.transaction(work).immediate() },
      },
    );
  }
}
