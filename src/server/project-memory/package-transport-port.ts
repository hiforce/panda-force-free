/** Persisted uploads use fixed 5 MiB ranges across restarts and transport implementations. */
export const memoryPackagePartBytes = 5 * 1024 * 1024;

export interface MemoryPackageObject {
  versionId: string;
  etag: string;
  size: number;
  intent: string;
}

export interface MemoryPackageMultipart {
  start(key: string, intent: string, signal?: AbortSignal): Promise<string>;
  list(key: string, signal?: AbortSignal): Promise<string[]>;
  put(key: string, upload: string, number: number, bytes: Uint8Array, signal?: AbortSignal): Promise<string>;
  complete(
    key: string,
    upload: string,
    parts: readonly string[],
    intent: string,
    size: number,
    signal?: AbortSignal,
  ): Promise<MemoryPackageObject>;
  read(
    key: string,
    object: MemoryPackageObject,
    start: number,
    size: number,
    digest: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  abort(key: string, upload: string, signal?: AbortSignal): Promise<void>;
  remove(key: string, intent: string, versionId?: string, signal?: AbortSignal): Promise<void>;
}

export interface MemoryPackageStorage {
  available(): Promise<boolean>;
  target(): Promise<{ profileId: string; digest: string; prefix: string; installation: string } | null>;
  multipart(profile: string, digest: string): Promise<MemoryPackageMultipart>;
  failure(error: unknown): { automatic: boolean; manual: boolean } | undefined;
}
