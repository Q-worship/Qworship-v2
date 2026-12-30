import {
  CLEAR_AFTER_MS,
  HOVER_HOLD_MS,
  REPLACE_AFTER_MS,
  keepsRows,
  waitBeforeShowing,
} from '../../client/src/features/dashboard/lib/hfbContextualDwell.js';

/**
 * How long contextual suggestions stay put. Client code, tested from here
 * because the client has no test runner; the file is pure and imports nothing.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean) => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}`));
};
const rows = (...references: string[]) => references.map((reference) => ({ reference }));
const shown = rows('A', 'B', 'C');

check('an empty panel shows verses at once', waitBeforeShowing([], shown, 0, false) === 0);
check('new verses wait their turn', waitBeforeShowing(shown, rows('X'), 5000, false) === REPLACE_AFTER_MS - 5000);
check('and then replace', waitBeforeShowing(shown, rows('X'), REPLACE_AFTER_MS, false) === 0);
check('a clear waits too', waitBeforeShowing(shown, [], 5000, false) === CLEAR_AFTER_MS - 5000);
check('for longer than a replacement does', waitBeforeShowing(shown, [], REPLACE_AFTER_MS, false) > 0);
check('and then clears', waitBeforeShowing(shown, [], CLEAR_AFTER_MS, false) === 0);
check('losing a lower row waits, even with the same first row', waitBeforeShowing(shown, rows('A', 'X', 'Y'), 1000, false) > 0);
check('so does reordering', waitBeforeShowing(shown, rows('A', 'C', 'B'), 1000, false) > 0);
check('new scores on the same rows do not wait', waitBeforeShowing(shown, rows('A', 'B', 'C'), 0, true) === 0);
check('nor does a row added below', waitBeforeShowing(rows('A'), rows('A', 'B'), 0, true) === 0);
check('the pointer on the panel holds it', waitBeforeShowing(shown, rows('X'), REPLACE_AFTER_MS + 1, true) > 0);
check('but not for ever', waitBeforeShowing(shown, rows('X'), HOVER_HOLD_MS, true) === 0);
check('an empty panel keeps nothing', !keepsRows([], shown));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
