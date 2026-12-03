import type { Database } from "bun:sqlite";

type Binding = string | number | null;

export interface ReadStatement<Row, Bindings extends Binding[]> {
  get(...values: Bindings): Row | null;
  all(...values: Bindings): Row[];
  iterate(...values: Bindings): IterableIterator<Row>;
}

export interface ReadQueries {
  query<Row = unknown, Bindings extends Binding[] = Binding[]>(sql: string): ReadStatement<Row, Bindings>;
}

/** Translates SQLite's native variadic binding type to the constrained read port. */
export function sqliteReadQueries(database: Pick<Database, "query">): ReadQueries {
  return {
    query<Row, Bindings extends Binding[]>(sql: string): ReadStatement<Row, Bindings> {
      return database.query<Row, Binding[]>(sql);
    },
  };
}
