import type { SQL } from "bun";
import { MySQLEditorialSession } from "../../editorial/mysql-session.js";
import { MySQLEditorialRepository } from "../../editorial/mysql-repository.js";
import { MySQLEditorialJobRepository } from "../../editorial/jobs/mysql-repository.js";
import { mysqlStoreFactory } from "./store-factory.js";

export const editorialStoreFactory = mysqlStoreFactory(["editorial"], (sql: SQL) => {
  const session = new MySQLEditorialSession(sql);
  return { session, proposals: new MySQLEditorialRepository(session), jobs: new MySQLEditorialJobRepository(session) };
});
