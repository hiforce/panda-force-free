/** Only call around a complete, replayable transaction or a side-effect-free read. */
export async function retryLockConflict<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      const errno = error && typeof error === "object" && "errno" in error ? Number(error.errno) : 0;
      if (attempt >= 2 || ![1213, 1205].includes(errno)) throw error;
      await Bun.sleep(20 * (attempt + 1));
    }
  }
}
