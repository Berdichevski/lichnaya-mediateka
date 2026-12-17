export class MultiThreadConversionError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'MultiThreadConversionError';
  }
}

/** A failed MT engine is retired for this tab's remaining queue. */
export function createConversionRecovery() {
  let preferSingleThread = false;
  return async function recover<T>(singleThread: boolean, signal: AbortSignal, attempt: (single: boolean) => Promise<T>, onFallback: () => void): Promise<T> {
    const single = singleThread || preferSingleThread;
    signal.throwIfAborted();
    try { return await attempt(single); }
    catch (error) {
      if (single || signal.aborted || !(error instanceof MultiThreadConversionError)) throw error;
      preferSingleThread = true;
      onFallback();
      signal.throwIfAborted();
      return attempt(true);
    }
  };
}
