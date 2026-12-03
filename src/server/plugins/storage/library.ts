import type { Database } from "bun:sqlite";
import type { TemplateLibraryStore } from "../ports.js";
import { TemplateLibraryWorkflow } from "./library-workflow.js";

export class SqliteTemplateLibrary extends TemplateLibraryWorkflow<"sync"> implements TemplateLibraryStore {
  constructor(db: Database) {
    super(
      "sync",
      "sqlite",
      {
        all: <R>(statement: string) => db.query<R, []>(statement).all(),
        get: <R>(statement: string, ...parameters: (string | number)[]) =>
          db.query<R, (string | number)[]>(statement).get(...parameters),
        run: (statement, ...parameters) => db.query(statement).run(...parameters),
      },
      {
        read: { transaction: (work) => work() },
        snapshot: { transaction: (work) => db.transaction(work)() },
        write: { transaction: (work) => db.transaction(work).immediate() },
      },
    );
  }
}
