import {
  ThematicTracker,
  TRACKER_DEFAULTS,
  type RankedCandidate,
} from '../src/modules/bible/semantic/thematicTracker.js';

/**
 * When the contextual engine is allowed to speak.
 *
 * No database, no model, no server: the trigger is the hard half of this
 * feature and it is pure on purpose. The failure that matters is not a wrong
 * verse -- nothing auto-projects -- it is speaking too often, because an
 * operator who learns to ignore the panel takes quote mode's credibility with
 * them. So most of these assert SILENCE.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

const verse = (ref: string, score: number): RankedCandidate => {
  const [book, cv] = ref.split(' ');
  const [chapter, v] = cv.split(':');
  return { book, chapter: Number(chapter), verse: Number(v), text: ref, score };
};
const refs = (out: { book: string; chapter: number; verse: number }[]) =>
  out.map((s) => `${s.book} ${s.chapter}:${s.verse}`).join(', ');

console.log('');

// ── Silence is the default ──────────────────────────────────────────────────
{
  const t = new ThematicTracker();
  const first = t.observe([verse('John 15:13', 0.62)], 0);
  check('one window says nothing, however strong the match', first.length === 0, refs(first));

  const second = t.observe([verse('John 15:13', 0.64)], 5000);
  check('two windows still say nothing', second.length === 0, refs(second));

  const third = t.observe([verse('John 15:13', 0.61)], 10000);
  check(
    'three consecutive windows earn the screen',
    third.length === 1 && third[0].verse === 13,
    refs(third),
  );
  check('and it reports how long it has held', third[0].heldMs === 10000, String(third[0].heldMs));
  check('and how many windows', third[0].windowsHeld === 3, String(third[0].windowsHeld));
}

// ── A passing mention never surfaces ────────────────────────────────────────
{
  const t = new ThematicTracker();
  t.observe([verse('Genesis 1:1', 0.55)], 0);
  t.observe([verse('Romans 8:28', 0.55)], 5000);
  const out = t.observe([verse('Psalms 23:1', 0.55)], 10000);
  check('three different verses in three windows surface nothing', out.length === 0, refs(out));
}

// ── A weak match is not evidence ────────────────────────────────────────────
{
  const t = new ThematicTracker();
  for (let i = 0; i < 6; i++) t.observe([verse('John 1:1', 0.1)], i * 5000);
  check('a verse below the score floor never surfaces, however persistent', t.observe([verse('John 1:1', 0.1)], 35000).length === 0);
}

// ── Digression, and coming back ─────────────────────────────────────────────
{
  const t = new ThematicTracker();
  t.observe([verse('Luke 15:11', 0.5)], 0);
  t.observe([verse('Luke 15:11', 0.5)], 5000);
  // One window on an aside -- a story about his father -- then back.
  t.observe([verse('Proverbs 3:5', 0.5)], 10000);
  const back = t.observe([verse('Luke 15:11', 0.5)], 15000);
  check(
    'a one-window aside does not reset the streak: preachers circle back',
    back.length === 1 && back[0].verse === 11,
    refs(back),
  );
}
{
  const t = new ThematicTracker();
  t.observe([verse('Luke 15:11', 0.5)], 0);
  t.observe([verse('Luke 15:11', 0.5)], 5000);
  t.observe([verse('Proverbs 3:5', 0.5)], 10000);
  t.observe([verse('Proverbs 3:5', 0.5)], 15000);
  const gone = t.observe([verse('Luke 15:11', 0.5)], 20000);
  check(
    'two windows away does forget it — the subject genuinely changed',
    gone.length === 0,
    refs(gone),
  );
}

// ── Three pills at most, longest-held first ─────────────────────────────────
{
  const t = new ThematicTracker();
  const five = [
    verse('John 15:13', 0.6), verse('Matthew 5:44', 0.59), verse('1 John 4:8', 0.58),
    verse('Romans 5:8', 0.57), verse('1 Corinthians 13:4', 0.56),
  ];
  t.observe(five, 0);
  t.observe(five, 5000);
  const out = t.observe(five, 10000);
  check('never more than three pills', out.length === 3, String(out.length));
  check(
    'ordered by how long each has held, not by score',
    out.every((s, i) => i === 0 || out[i - 1].windowsHeld >= s.windowsHeld),
  );
}
{
  // A newcomer with a better score must not displace a verse that has held.
  const t = new ThematicTracker();
  const held = verse('John 15:13', 0.45);
  t.observe([held], 0);
  t.observe([held], 5000);
  t.observe([held], 10000);
  const out = t.observe([held, verse('Psalms 1:1', 0.95)], 15000);
  check(
    'a stronger newcomer does not jump ahead of a verse that has held',
    out[0].book === 'John',
    refs(out),
  );
}

// ── Reset ───────────────────────────────────────────────────────────────────
{
  const t = new ThematicTracker();
  t.observe([verse('John 3:16', 0.7)], 0);
  t.observe([verse('John 3:16', 0.7)], 5000);
  check('the same verse over two windows is one streak, not two', t.tracked === 1, String(t.tracked));
  t.reset();
  check('reset leaves nothing tracked', t.tracked === 0, String(t.tracked));
  const after = t.observe([verse('John 3:16', 0.7)], 10000);
  check('so a new sermon starts silent even on the same verse', after.length === 0, refs(after));
}

// ── Nothing in, nothing out ─────────────────────────────────────────────────
{
  const t = new ThematicTracker();
  check('an empty window surfaces nothing', t.observe([], 0).length === 0);
  for (let i = 0; i < 5; i++) t.observe([], i * 1000);
  check('silence stays silent', t.observe([], 9000).length === 0);
  check('and nothing accumulates', t.tracked === 0, String(t.tracked));
}

// ── The defaults are the decision ───────────────────────────────────────────
check('three windows held is the bar', TRACKER_DEFAULTS.minWindowsHeld === 3);
check('three pills is the ceiling', TRACKER_DEFAULTS.maxSuggestions === 3);
check('one window of absence is forgiven', TRACKER_DEFAULTS.forgetAfterMisses === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
