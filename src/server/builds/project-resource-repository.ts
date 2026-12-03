import type { Database } from "bun:sqlite";
import type { SiteBuild } from "../../shared/builds/jobs.js";
import type { ResourceInputLedger } from "./resource-input-port.js";
import { ProjectResourceWorkflow, type ProjectResourceRecords } from "./project-resource-workflow.js";

export type { ProjectResourceRecords } from "./project-resource-workflow.js";

export function installProjectResourceSchema(db: Database) {
  db.exec(`ALTER TABLE site_builds ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN(0,1));
    CREATE TABLE site_build_resource_inputs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN(0,1)),reservedBytes INTEGER NOT NULL CHECK(reservedBytes>=0));
    UPDATE site_build_schema SET version=3 WHERE id=1;`);
}

export class ProjectResourceRepository
  extends ProjectResourceWorkflow<"sync">
  implements ResourceInputLedger<SiteBuild>
{
  constructor(db: Database, records: ProjectResourceRecords) {
    const direct = { transaction: <T>(work: () => T) => work() };
    super({
      mode: "sync",
      dialect: "sqlite",
      records,
      rows: {
        get: <T>(statement: string, ...values: (string | number)[]) =>
          db.query<T, (string | number)[]>(statement).get(...values),
        all: <T>(statement: string) => db.query<T, []>(statement).all(),
        run: (statement, ...values) => db.query(statement).run(...values),
      },
      transactions: {
        read: direct,
        update: direct,
        write: { transaction: (work) => db.transaction(work).immediate() },
      },
    });
  }
}
