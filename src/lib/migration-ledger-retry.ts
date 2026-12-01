/** Retry only the known pg read timeout; caller owns and closes a fresh client per attempt. */
export async function readMigrationLedgerWithRetry<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Error) || (error as { stage?: unknown }).stage !== "bootstrap" ||
        !(error.cause instanceof Error) || error.cause.message !== "Query read timeout") {
      throw error;
    }
    return await read();
  }
}
