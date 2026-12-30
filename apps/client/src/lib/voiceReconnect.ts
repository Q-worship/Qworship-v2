/**
 * When a dropped voice connection is quietly tried again.
 *
 * Three tries over about ten seconds, then it fails out loud. Pure, so it is
 * tested from the server package: `pnpm test:voice-reconnect`.
 */
export const RETRY_DELAYS_MS = [1000, 3000, 6000];
/** A connection that lasted this long was a good one, so a new drop gets fresh tries. */
export const STABLE_AFTER_MS = 30_000;

/** Tries already used, given how long the connection that just closed had been open. */
export function retriesUsed(usedSoFar: number, openForMs: number): number {
  return openForMs >= STABLE_AFTER_MS ? 0 : usedSoFar;
}

/** Milliseconds until the next try, or null to stop and tell the operator. */
export function nextRetryDelay(closeCode: number, used: number): number | null {
  // 4000 and up are our server's own decisions: signed out, out of hours, over
  // the session limit. Trying again would only be told the same thing.
  if (closeCode >= 4000) return null;
  return RETRY_DELAYS_MS[used] ?? null;
}
