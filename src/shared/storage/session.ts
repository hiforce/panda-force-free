import { isMetadataPending, mapMetadata } from "../async-value.js";

export type StorageMode = "sync" | "async";
export type StorageValue<T> = T | Promise<T>;
export type StorageResult<M extends StorageMode, T> = M extends "sync" ? T : Promise<T>;
type TransactionWork<M extends StorageMode, T> = M extends "sync" ? T : StorageValue<T>;

export interface StorageTransaction<M extends StorageMode, Context = void> {
  transaction<T>(work: (context: Context) => TransactionWork<M, T>): StorageResult<M, T>;
}

async function asynchronous<T>(work: () => StorageValue<T>): Promise<T> {
  return work();
}

/** Evaluate the same rule with direct SQLite results or async native operations. */
export class StorageEvaluation<M extends StorageMode> {
  constructor(
    protected readonly mode: M,
    private operation: string,
  ) {}

  protected synchronous<T>(value: StorageValue<T>): T {
    if (!isMetadataPending(value)) return value as T;
    void Promise.resolve(value).catch(() => undefined);
    throw new Error(`An asynchronous ${this.operation} operation cannot run inside a SQLite transaction`);
  }

  step<T, R>(value: StorageValue<T>, next: (ready: T) => StorageValue<R>): StorageValue<R> {
    return this.mode === "sync" ? next(this.synchronous(value)) : mapMetadata(value, next);
  }

  run<T>(work: () => StorageValue<T>): StorageResult<M, T> {
    return (this.mode === "sync" ? this.synchronous(work()) : asynchronous(work)) as StorageResult<M, T>;
  }
}

/** Keeps callback evaluation inside the native transaction chosen by the persistence owner. */
export class StorageSession<M extends StorageMode, Context = void> extends StorageEvaluation<M> {
  constructor(
    mode: M,
    private transactions: StorageTransaction<M, Context>,
    operation: string,
  ) {
    super(mode, operation);
  }

  transaction<T>(work: (context: Context) => StorageValue<T>): StorageResult<M, T> {
    const callback = (context: Context) =>
      (this.mode === "sync" ? this.synchronous(work(context)) : work(context)) as TransactionWork<M, T>;
    return this.transactions.transaction(callback);
  }

  sequence<T>(items: Iterable<T>, write: (item: T) => StorageValue<unknown>): StorageValue<unknown> {
    let effect: StorageValue<unknown> = undefined;
    for (const item of items) effect = this.step(effect, () => write(item));
    return effect;
  }

  map<T, R>(items: readonly T[], read: (item: T) => StorageValue<R>): StorageValue<R[]> {
    if (this.mode === "sync") return items.map((item) => this.synchronous(read(item)));
    return Promise.all(items.map((item) => asynchronous(() => read(item))));
  }
}
