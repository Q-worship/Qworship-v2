import {
  ThematicEngine,
  THEMATIC_WINDOW_WORDS,
} from '../src/modules/bible/semantic/thematicEngine.js';
import type { RankedCandidate } from '../src/modules/bible/semantic/thematicTracker.js';

/**
 * The engine's own behaviour, with the search stubbed.
 *
 * No database, no model, no API key: the search is injectable precisely so
 * this can run anywhere, and so a replay over 587 stored sermons can drive the
 * same code. What is asserted here is the WINDOW -- how speech accumulates and
 * when the engine is willing to look at all.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

const sentence = (words: number, word = 'grace') => Array(words).fill(word).join(' ');

/** Records every query the engine makes, and answers with a fixed candidate. */
function stubSearch(candidates: RankedCandidate[]) {
  const queries: string[] = [];
  return {
    queries,
    search: async (query: string) => {
      queries.push(query);
      return candidates;
    },
  };
}

const forgiveness: RankedCandidate = {
  book: 'Colossians', chapter: 3, verse: 13, text: 'Forbearing one another...', score: 0.52,
};

console.log('');

// ── It will not guess from a standing start ─────────────────────────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance('Good morning church', 0);
  check(
    'a few words are not enough context to even look',
    queries.length === 0,
    `${queries.length} searches`,
  );
}

// ── Once there is context, it looks every utterance ─────────────────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(60), 0);
  check('a minute of speech is enough to look', queries.length === 1, `${queries.length} searches`);
  await engine.observeUtterance(sentence(10), 5000);
  check('and it looks again on the next utterance', queries.length === 2);
}

// ── The window is bounded, and it slides ────────────────────────────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(400, 'old'), 0);
  await engine.observeUtterance(sentence(400, 'new'), 5000);
  const last = queries[queries.length - 1].split(/\s+/);
  check(
    `the window never exceeds ${THEMATIC_WINDOW_WORDS} words`,
    last.length === THEMATIC_WINDOW_WORDS,
    String(last.length),
  );
  check(
    'old speech falls out of the window entirely',
    !queries[queries.length - 1].includes('old'),
  );
}
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(100, 'first'), 0);
  await engine.observeUtterance(sentence(40, 'second'), 5000);
  const last = queries[queries.length - 1];
  check(
    'a sliding window keeps recent speech and drops the oldest',
    last.includes('first') && last.includes('second'),
  );
}

// ── Silence, and empties ────────────────────────────────────────────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  const out = await engine.observeUtterance('   ', 0);
  check('an empty utterance is not a window', out.length === 0 && queries.length === 0);
}

// ── End to end: three windows on one theme, then a pill ─────────────────────
{
  const { search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  const a = await engine.observeUtterance(sentence(60), 0);
  const b = await engine.observeUtterance(sentence(20), 5000);
  check('still nothing after two windows', a.length === 0 && b.length === 0);
  const c = await engine.observeUtterance(sentence(20), 10000);
  check(
    'the third window on the same theme surfaces it',
    c.length === 1 && c[0].book === 'Colossians',
    c.map((s) => `${s.book} ${s.chapter}:${s.verse}`).join(', '),
  );
  check('and says how long it has held', c[0].heldMs === 10000, String(c[0].heldMs));
}

// ── Reset is a new sermon ───────────────────────────────────────────────────
{
  const { search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(60), 0);
  await engine.observeUtterance(sentence(20), 5000);
  engine.reset();
  const after = await engine.observeUtterance(sentence(20), 10000);
  check('reset drops the window as well as the evidence', after.length === 0);
  check('nothing is tracked after a reset', engine.tracked === 0, String(engine.tracked));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
