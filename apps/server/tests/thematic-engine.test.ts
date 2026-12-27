import {
  ThematicEngine,
  THEMATIC_WINDOW_WORDS,
  THEMATIC_STRIDE_WORDS,
  THEMATIC_MAX_WINDOW_SCORE,
} from '../src/modules/bible/semantic/thematicEngine.js';
import type { RankedCandidate } from '../src/modules/bible/semantic/thematicTracker.js';

/**
 * The engine's own behaviour, with the search stubbed.
 *
 * No database, no model, no API key: the search is injectable precisely so
 * this can run anywhere, and so a replay over 587 stored sermons can drive the
 * same code. What is asserted here is the WINDOW -- how speech accumulates and
 * when the engine is willing to look at all.
 *
 * THE STRIDE IS THE POINT OF HALF OF THESE. The engine scored its window on
 * every single utterance until 2026-12-23, when the corpus replay showed that
 * this made the tracker's streak gate meaningless: segments average ~11.5
 * words, so consecutive windows shared ~90% of their text and 75.2% of all
 * suggestions came out at exactly the three-window minimum. These tests pin
 * the fix, because reverting to per-utterance scoring would look harmless and
 * pass every other assertion in the file.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

const sentence = (words: number, word = 'grace') => Array(words).fill(word).join(' ');
const refsOf = (out: { book: string; chapter: number; verse: number }[]) =>
  out.map((s) => `${s.book} ${s.chapter}:${s.verse}`).join(', ') || 'nothing';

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
/**
 * The same passage, found three times over.
 *
 * Used wherever a test is about the ENGINE -- windowing, strides, reset -- so
 * that it is not also a test of the tracker's evidence gate. Three candidates
 * from Colossians 3 is three votes in one window, which is enough to speak
 * immediately; a lone verse needs three windows, and that path is covered
 * explicitly below and in thematic-tracker.test.ts.
 */
const corroborated: RankedCandidate[] = [
  forgiveness,
  {
    book: 'Colossians', chapter: 3, verse: 12, score: 0.50,
    text: 'Put on therefore, as the elect of God, holy and beloved, bowels of mercies, kindness',
  },
  {
    book: 'Colossians', chapter: 3, verse: 14, score: 0.48,
    text: 'And above all these things put on charity, which is the bond of perfectness',
  },
];

console.log('');

// ── The ceiling: silent when it is TOO right ────────────────────────────────
//
// Measured, with no overlap: prayer and praise register puts its nearest verse
// at 0.702-0.765, while real teaching sits at 0.365-0.615. Very high
// similarity means the speaker is effectively SAYING the verse, and a
// suggestion is then a mirror rather than a contribution -- verbatim reading
// being quote mode's question, which it answers better.
{
  const reciting: RankedCandidate = {
    book: '1 Thessalonians', chapter: 1, verse: 2,
    text: 'We give thanks to God always for you all...', score: 0.74,
  };
  const { queries, search } = stubSearch([
    reciting,
    {
      book: '1 Thessalonians', chapter: 1, verse: 3, score: 0.72,
      text: 'Remembering without ceasing your work of faith, and labour of love, and patience of hope',
    },
    {
      book: '1 Thessalonians', chapter: 1, verse: 4, score: 0.70,
      text: 'Knowing, brethren beloved, your election of God',
    },
  ]);
  const engine = new ThematicEngine({ search });
  let out = await engine.observeUtterance(sentence(60), 0);
  out = await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 5000);
  out = await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 10000);
  check(
    'devotional register scoring above the ceiling surfaces nothing, ever',
    out.length === 0,
    out.map((s) => `${s.book} ${s.chapter}:${s.verse} @${s.score}`).join(', '),
  );
  check('the windows were still scored — the cost is paid', queries.length >= 3, String(queries.length));
  check('and reported as ignored rather than silently dropped', engine.skipped >= 3, String(engine.skipped));
  check('nothing accumulated from them', engine.tracked === 0, String(engine.tracked));
}
{
  // A skipped window must not DECAY a streak either: a preacher who breaks
  // into prayer mid-point has not changed the subject.
  const teaching: RankedCandidate = {
    book: 'Matthew', chapter: 18, verse: 21, text: 'Lord, how oft shall my brother sin...', score: 0.52,
  };
  const prayer: RankedCandidate = {
    book: 'Psalms', chapter: 106, verse: 1, text: 'O give thanks unto the LORD...', score: 0.75,
  };
  const engine = new ThematicEngine({
    search: async (q: string) =>
      q.includes('pray')
        ? [
            prayer,
            { ...prayer, verse: 2, score: 0.74, text: 'Who can utter the mighty acts of the LORD, shew forth all his praise' },
            { ...prayer, verse: 3, score: 0.73, text: 'Blessed are they that keep judgment, and he that doeth righteousness at all times' },
          ]
        : [
            teaching,
            { ...teaching, verse: 22, score: 0.51, text: 'Jesus saith unto him, I say not unto thee, Until seven times, but, Until seventy times seven' },
            { ...teaching, verse: 35, score: 0.49, text: 'So likewise shall my heavenly Father do also unto you, if ye from your hearts forgive not' },
          ],
  });
  const built = await engine.observeUtterance(sentence(60, 'forgive'), 0);
  check('the teaching passage surfaced first', built.length >= 1, refsOf(built));
  await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS, 'pray'), 5000);
  // A FULL window of teaching, so the prayer words have left the window
  // entirely -- otherwise this asserts the stub's keyword test rather than the
  // engine's behaviour.
  const after = await engine.observeUtterance(sentence(THEMATIC_WINDOW_WORDS, 'forgive'), 10000);
  check(
    'a prayer in the middle of a point does not cost the evidence already built',
    after.length >= 1 && after.every((x) => x.book === 'Matthew'),
    refsOf(after),
  );
}
{
  const justUnder: RankedCandidate = {
    book: 'Matthew', chapter: 6, verse: 14, text: 'For if ye forgive men their trespasses...',
    score: THEMATIC_MAX_WINDOW_SCORE - 0.01,
  };
  const { search } = stubSearch([
    justUnder,
    {
      ...justUnder, verse: 15, score: THEMATIC_MAX_WINDOW_SCORE - 0.02,
      text: 'But if ye forgive not men their trespasses, neither will your Father forgive your trespasses',
    },
    {
      ...justUnder, verse: 12, score: THEMATIC_MAX_WINDOW_SCORE - 0.03,
      text: 'And forgive us our debts, as we forgive our debtors',
    },
  ]);
  const engine = new ThematicEngine({ search });
  const out = await engine.observeUtterance(sentence(60), 0);
  check(
    'a strong match just under the ceiling is still allowed through',
    out.length >= 1 && out[0].book === 'Matthew',
    refsOf(out),
  );
}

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

// ── Once there is context, it looks — but only once per stride ─────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(60), 0);
  check('a minute of speech is enough to look', queries.length === 1, `${queries.length} searches`);
  await engine.observeUtterance(sentence(10), 5000);
  check(
    'it does NOT look again on a short next utterance',
    queries.length === 1,
    `${queries.length} searches`,
  );
  await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 10000);
  check('it looks again once a stride of new speech has arrived', queries.length === 2);
}

// ── Between strides the panel holds, rather than blinking ──────────────────
{
  const { search } = stubSearch(corroborated);
  const engine = new ThematicEngine({ search });
  const surfaced = await engine.observeUtterance(sentence(60), 0);
  check('one window of an agreed passage surfaces it', surfaced.length >= 1, refsOf(surfaced));
  const between = await engine.observeUtterance(sentence(5), 1000);
  check(
    'a short utterance between strides keeps the same suggestion on screen',
    between.length === surfaced.length && between[0]?.book === 'Colossians',
    refsOf(between),
  );
}

// ── A sermon of short utterances must not race the streak gate ─────────────
{
  const { queries, search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  // 40 utterances of 12 words is 480 words -- the shape of real transcript
  // segments, which average ~11.5. Per-utterance scoring looked 40 times at a
  // window that barely moved; a stride of 45 looks about ten.
  for (let i = 0; i < 40; i++) await engine.observeUtterance(sentence(12), i * 3000);
  // Utterances are quantised: the stride is only checked between them, so a
  // 12-word utterance against a 20-word stride means an evaluation every
  // SECOND utterance (24 words), not every 20 words. Deriving the expectation
  // the same way the engine does keeps this honest when either constant moves
  // -- an earlier version divided by the stride alone and passed by luck.
  const wordsPerEval = Math.ceil(THEMATIC_STRIDE_WORDS / 12) * 12;
  const expected = Math.floor((40 * 12) / wordsPerEval);
  check(
    'short utterances are batched into strides, not scored one by one',
    queries.length <= expected + 1 && queries.length >= expected - 1,
    `${queries.length} searches for 480 words, expected about ${expected}`,
  );
  check(
    'and that is far fewer searches than utterances',
    queries.length < 40 / 2 + 1,
    `${queries.length} searches for 40 utterances`,
  );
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
  // A full stride, so the window is actually scored again.
  await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS, 'second'), 5000);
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

// ── End to end: agreement is fast, a lone verse is not ──────────────────────
{
  const { search } = stubSearch(corroborated);
  const engine = new ThematicEngine({ search });
  const a = await engine.observeUtterance(sentence(60), 0);
  check(
    'three verses of one passage in one window is enough to speak',
    a.length >= 1 && a[0].book === 'Colossians',
    a.map((s) => `${s.book} ${s.chapter}:${s.verse}`).join(', ') || 'nothing',
  );
}
{
  // THE OTHER HALF, and the one that keeps this honest: a single verse with
  // nothing corroborating it still has to hold, however well it scores.
  const { search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  const a = await engine.observeUtterance(sentence(60), 0);
  const b = await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 5000);
  check('one lone verse says nothing', a.length === 0 && b.length === 0, refsOf(b));
  const c = await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 10000);
  check(
    'a lone verse still needs three windows',
    c.length === 1 && c[0].book === 'Colossians',
    refsOf(c),
  );
  check('and says how long it has held', c[0].heldMs === 10000, String(c[0].heldMs));
}

// ── Progress: honest about activity, silent about the subject ───────────────
//
// These exist because an empty panel could not be told apart from a dead one,
// and the engine needs agreement before it may speak at all.
{
  const lone: RankedCandidate = {
    book: 'Habakkuk', chapter: 2, verse: 4, score: 0.45,
    text: 'Behold, his soul which is lifted up is not upright in him: but the just shall live by his faith',
  };
  const { search } = stubSearch([lone]);
  const engine = new ThematicEngine({ search });

  check('nothing is forming before the first window', engine.progress.forming === 0);
  await engine.observeUtterance(sentence(60), 0);
  const p1 = engine.progress;
  check(
    'one window of a lone verse is visible as progress, not as a suggestion',
    p1.forming === 1 && p1.needed === 3,
    `forming ${p1.forming} of ${p1.needed}`,
  );
  check('and it is not reciting', p1.reciting === false);

  await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 5000);
  check('progress advances with the evidence', engine.progress.forming === 2, String(engine.progress.forming));

  const out = await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 10000);
  check('and once it has spoken, nothing is still forming', out.length === 1 && engine.progress.forming === 0,
    `${out.length} shown, forming ${engine.progress.forming}`);
}
{
  // A window above the ceiling reports itself as reciting, which is the
  // silence most likely to be mistaken for a fault.
  const reciting: RankedCandidate = {
    book: 'Psalms', chapter: 106, verse: 1, score: 0.75,
    text: 'Praise ye the LORD. O give thanks unto the LORD, for he is good: for his mercy endureth for ever',
  };
  const { search } = stubSearch([reciting]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(60), 0);
  check('a skipped window says so', engine.progress.reciting === true);
  check('and nothing accumulated from it', engine.progress.forming === 0, String(engine.progress.forming));
}

// ── Reset is a new sermon ───────────────────────────────────────────────────
{
  const { search } = stubSearch([forgiveness]);
  const engine = new ThematicEngine({ search });
  await engine.observeUtterance(sentence(60), 0);
  await engine.observeUtterance(sentence(THEMATIC_STRIDE_WORDS), 5000);
  engine.reset();
  // Checked immediately, BEFORE any further speech. Feeding an utterance first
  // and then asserting nothing is tracked tests the wrong thing: a fresh
  // evaluation is supposed to start building evidence again, so that assertion
  // only passed while the window happened to be wide enough to swallow the
  // utterance whole.
  check('reset clears the evidence at once', engine.tracked === 0, String(engine.tracked));
  const after = await engine.observeUtterance(sentence(20), 10000);
  check('and the next utterance cannot surface anything on its own', after.length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
