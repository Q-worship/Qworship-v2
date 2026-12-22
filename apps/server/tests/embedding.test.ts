import { cosineSimilarity } from '../src/modules/bible/semantic/embedding.service.js';

/**
 * The vector maths, without a database, a server, or an API key.
 *
 * Small surface, but it is the scoring every semantic suggestion will rest on,
 * and the two failure modes it has are both silent: a wrong length comparing
 * as similar, and a zero vector scoring 1 against everything.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

console.log('');

check('a vector is identical to itself', close(cosineSimilarity([1, 2, 3], [1, 2, 3]), 1));
check('opposites score -1', close(cosineSimilarity([1, 0], [-1, 0]), -1));
check('perpendicular vectors score 0', close(cosineSimilarity([1, 0], [0, 1]), 0));
check(
  'magnitude does not matter, only direction',
  close(cosineSimilarity([1, 2, 3], [10, 20, 30]), 1),
);
check(
  'a nearer vector scores higher than a further one',
  cosineSimilarity([1, 1, 0], [1, 0.9, 0]) > cosineSimilarity([1, 1, 0], [1, 0, 0.5]),
);

// ── The silent failures ─────────────────────────────────────────────────────
// Mismatched lengths mean the two came from different models or dimension
// settings. Scoring them anyway would silently rank a stale row against a
// fresh query, which is why `dims` is stored on every verse.
check(
  'vectors of different lengths score 0, not a partial match',
  cosineSimilarity([1, 2, 3], [1, 2]) === 0,
);
check('an empty vector scores 0', cosineSimilarity([], []) === 0);
// A zero vector has no direction; dividing by its magnitude is a NaN that
// would sort as a silent top result.
check('a zero vector scores 0 rather than NaN', cosineSimilarity([0, 0, 0], [1, 2, 3]) === 0);
check(
  'two zero vectors score 0 rather than NaN',
  cosineSimilarity([0, 0], [0, 0]) === 0,
);
check(
  'no result is ever NaN',
  [
    cosineSimilarity([0, 0], [0, 0]),
    cosineSimilarity([1], [0]),
    cosineSimilarity([], [1]),
  ].every((n) => Number.isFinite(n)),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
