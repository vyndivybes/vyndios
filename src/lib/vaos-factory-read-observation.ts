/**
 * Timestamp the observation on the VYNDI producer clock before reading.
 * This is a conservative freshness bound for multi-query reads.
 */
export async function observeVaosFactoryRead<T extends object>(
  read: (observedAt: string) => T | Promise<T>,
  now: () => Date = () => new Date(),
) {
  const observedAt = now().toISOString();
  const data = await read(observedAt);
  return { ...data, observedAt, observedAtAuthority: "VYNDI_READ_STARTED_AT" as const };
}
