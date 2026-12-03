import type { StorageValue } from "./session.js";

export type StorageBinding = string | number;

export interface StorageStatement<Row, Bindings extends StorageBinding[] = StorageBinding[]> {
  get(...values: Bindings): StorageValue<Row | null>;
  all(...values: Bindings): StorageValue<Row[]>;
  run(...values: Bindings): StorageValue<unknown>;
}

export interface StorageQueries {
  query<Row, Bindings extends StorageBinding[] = StorageBinding[]>(sql: string): StorageStatement<Row, Bindings>;
}

/** Adapt native statements that accept every supported binding to a query's specific tuple. */
export function storageQueries(prepare: <Row>(sql: string) => StorageStatement<Row>): StorageQueries {
  return {
    query<Row, Bindings extends StorageBinding[]>(sql: string): StorageStatement<Row, Bindings> {
      return prepare<Row>(sql);
    },
  };
}
