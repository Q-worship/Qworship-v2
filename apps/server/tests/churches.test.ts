import { churchCreationKey, normalizeChurchName } from '../src/modules/organization/organization.service.js';

/**
 * The rule that stops one church being created twice, without a database.
 *
 * 32 duplicate groups were cleaned out of production and 15 of them were
 * created less than a second apart — one pair two milliseconds apart. The
 * guard is a unique index on this key, so what the key considers "the same
 * submission" is the whole of the rule.
 */
let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

const OWNER = '6af880806220feab616c6e0b';
const OTHER = '6af4f6d7e13bd81e33b59851';
const T = 1_700_000_000_000; // inside a minute, with room either side

console.log('');

check(
  'the same submission twice is one key',
  churchCreationKey(OWNER, 'Hilltop Church', T) === churchCreationKey(OWNER, 'Hilltop Church', T + 2),
  'the real pair was two milliseconds apart',
);

check(
  'case does not make a second church',
  churchCreationKey(OWNER, 'Hilltop Church', T) === churchCreationKey(OWNER, 'hilltop church', T),
);

check(
  'nor does stray whitespace',
  churchCreationKey(OWNER, '  Hilltop   Church ', T) === churchCreationKey(OWNER, 'Hilltop Church', T),
  "\"Vianney's Church \" is in the data with a trailing space",
);

check(
  'a different owner is a different church',
  churchCreationKey(OWNER, 'Hilltop Church', T) !== churchCreationKey(OTHER, 'Hilltop Church', T),
  'two owners may both have a Grace Chapel',
);

check(
  'a different name is a different church',
  churchCreationKey(OWNER, 'Hilltop Church', T) !== churchCreationKey(OWNER, 'Hilltop Church Annexe', T),
);

check(
  'the same church next week is allowed',
  churchCreationKey(OWNER, 'Hilltop Church', T) !== churchCreationKey(OWNER, 'Hilltop Church', T + 7 * 24 * 3600_000),
  'the guard must not become the unique index this project refuses to add',
);

// The seam, asserted rather than left to be discovered: a minute boundary
// splits one submission into two keys. The two-minute lookback is what
// covers it, and this test exists so nobody widens the bucket believing the
// index alone is enough.
{
  // A genuinely minute-aligned boundary: 1_700_000_040_000 is divisible by
  // 60_000. The first pair chosen here was not, both sides fell in one
  // bucket, and the test failed — which is the test doing its job.
  const justBefore = 1_700_000_039_999;
  const justAfter = 1_700_000_040_001;
  check(
    'a minute boundary does split the key — the lookback covers that',
    churchCreationKey(OWNER, 'Hilltop Church', justBefore) !== churchCreationKey(OWNER, 'Hilltop Church', justAfter),
    'documented seam, not a defect',
  );
}

check('an empty name normalises to nothing', normalizeChurchName('   ') === '');
check('a missing name does not throw', normalizeChurchName(undefined) === '');

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail > 0 ? 1 : 0);
