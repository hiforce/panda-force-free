export interface StoredRecord {
  id: string;
  kind: string;
  owner: string;
  revision: number;
  data: string;
  updatedAt: number;
}
export interface RecordList {
  limit: number;
  oldestFirst?: boolean;
  updatedThrough?: number;
}
export interface RecordTransaction {
  get(id: string): Promise<StoredRecord | null>;
  list(kind: string, owner?: string, page?: RecordList): Promise<StoredRecord[]>;
  put(record: StoredRecord, expectedRevision: number | null): Promise<void>;
  remove(id: string, expectedRevision: number): Promise<void>;
}
export interface RecordStore {
  readMany?(kind: string, owner: string, ids: readonly string[]): Promise<StoredRecord[]>;
  read(id: string): Promise<StoredRecord | null>;
  list(kind: string, owner?: string, page?: RecordList): Promise<StoredRecord[]>;
  transaction<T>(work: (transaction: RecordTransaction) => Promise<T>): Promise<T>;
  close(): void | Promise<void>;
}
