/**
 * When a change to the contextual suggestions may reach the screen.
 *
 * Pure, so the timing can be tested without a browser:
 * `pnpm --filter @qworship/server test:contextual-dwell`.
 */

/** Read three verses, choose one, reach the button: how long newer ones wait. */
export const REPLACE_AFTER_MS = 15_000;
/**
 * How long verses stay once the engine has nothing to put in their place.
 * Longer, because an empty panel helps nobody: this wait delays no newer verse.
 */
export const CLEAR_AFTER_MS = 30_000;
/**
 * The pointer resting on the panel holds it still, up to this long after it was
 * shown. Capped, because the pointer is also left there after a click.
 */
export const HOVER_HOLD_MS = 60_000;
const HOVER_RECHECK_MS = 500;

type Row = { reference: string };

/** Every row stays exactly where it is; at most new ones are added below. */
export function keepsRows(current: Row[], next: Row[]): boolean {
  return current.length > 0 && current.every((row, i) => next[i]?.reference === row.reference);
}

/** Milliseconds until `next` may be shown; 0 means now. */
export function waitBeforeShowing(
  current: Row[],
  next: Row[],
  elapsedMs: number,
  hovering: boolean,
): number {
  if (current.length === 0 || keepsRows(current, next)) return 0;
  const floor = next.length === 0 ? CLEAR_AFTER_MS : REPLACE_AFTER_MS;
  if (elapsedMs < floor) return floor - elapsedMs;
  return hovering && elapsedMs < HOVER_HOLD_MS ? HOVER_RECHECK_MS : 0;
}
