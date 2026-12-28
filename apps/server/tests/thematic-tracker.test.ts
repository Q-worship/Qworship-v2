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
  // Distinct placeholder TEXT, not the reference, and distinct in WORDS.
  // Agreement requires verses that say different things, and the duplicate
  // check strips digits -- so "text for Matthew 6:14" and "text for Matthew
  // 6:15" are the same word set and would merge into one vote. The nonce
  // tokens below are letters, so they survive that and keep each sibling
  // genuinely distinct.
  const letter = 'abcdefghijklmnopqrstuvwxyz'[Number(v) % 26];
  return {
    book,
    chapter: Number(chapter),
    verse: Number(v),
    text: `${book} ${letter}aa ${letter}bb ${letter}cc ${letter}dd ${letter}ee`,
    score,
  };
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
  check('two windows still say nothing, for a verse standing alone', second.length === 0, refs(second));

  const third = t.observe([verse('John 15:13', 0.61)], 10000);
  check(
    'three windows earn the screen for an uncorroborated verse',
    third.length === 1 && third[0].verse === 13,
    refs(third),
  );
  check('and it reports how long it has held', third[0].heldMs === 10000, String(third[0].heldMs));
  check('and how many windows', third[0].windowsHeld === 3, String(third[0].windowsHeld));

  // One window is still silence, and that is the part that must not erode. A
  // single window is one sentence glancing off a verse; the gate exists so
  // that cannot reach the screen.
  const fresh = new ThematicTracker();
  check(
    'a strong match on its own first window is still not enough',
    fresh.observe([verse('Psalms 23:1', 0.95)], 0).length === 0,
  );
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

// ── Three pills at most, most relevant first ────────────────────────────────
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
    'ordered by score among those that have earned a place',
    out.every((s, i) => i === 0 || out[i - 1].score >= s.score),
    refs(out),
  );
}
{
  // THE REGRESSION THIS FILE EXISTS TO CATCH, found by live test 2026-12-23.
  //
  // Duration used to be the ordering as well as the gate. Because consecutive
  // windows overlap by 62%, a barely-relevant verse that merely LINGERS
  // accumulates duration, and sorting on duration then puts it above a verse
  // the search ranked first. A real forgiveness sermon surfaced Luke 16:5
  // while Matthew 6:14 sat at rank 1 of the search, unshown.
  //
  // Both verses here have cleared the gate, so stability is not in question.
  // The only question left is which is closer to what is being said.
  const t = new ThematicTracker();
  const lingering = verse('Genesis 19:9', 0.28);
  const relevant = verse('Matthew 6:14', 0.47);
  t.observe([lingering], 0);
  t.observe([lingering], 5000);
  t.observe([lingering, relevant], 10000);
  t.observe([lingering, relevant], 15000);
  const out = t.observe([lingering, relevant], 20000);
  check(
    'a long-held weak verse does not outrank a relevant one that also qualified',
    out.length === 2 && out[0].book === 'Matthew',
    refs(out),
  );
  check(
    'and the weak one is still shown, just second',
    out.some((s) => s.book === 'Genesis'),
    refs(out),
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

// ── Agreement: the fast path, and the whole point ───────────────────────────
//
// Three verses of one chapter in a single window is three independent votes
// for the same subject, not three coincidences. Measured over four scripts,
// forgiveness teaching averaged a largest-group of 2.25 against 1.30-1.33 for
// prayer and for anxiety teaching the engine has no confident answer to.
{
  const t = new ThematicTracker();
  const out = t.observe(
    [verse('Matthew 6:14', 0.47), verse('Matthew 6:15', 0.46), verse('Matthew 6:12', 0.44)],
    0,
  );
  check(
    'an agreed passage speaks on its FIRST window',
    out.length >= 1 && out[0].book === 'Matthew',
    refs(out),
  );
  check('and the strongest member leads', out[0].verse === 14, refs(out));
}
{
  // Scattered singletons are what "about nothing in particular" looks like,
  // and they must not add up to agreement however many there are.
  const t = new ThematicTracker();
  const scattered = [
    verse('Psalms 66:8', 0.52), verse('1 Chronicles 16:35', 0.51),
    verse('Philemon 1:4', 0.50), verse('Jeremiah 3:15', 0.49),
    verse('2 Timothy 4:5', 0.48), verse('Galatians 1:9', 0.47),
  ];
  check('eight scattered verses in one window say nothing', t.observe(scattered, 0).length === 0);
  check('and still nothing on a second', t.observe(scattered, 5000).length === 0);
  const third = t.observe(scattered, 10000);
  check(
    'only persistence earns them the screen, which takes three windows',
    third.length === 3,
    refs(third),
  );
}
{
  // A pair agrees twice over, so two windows is enough -- between the lone
  // verse's three and the agreed trio's one.
  const t = new ThematicTracker();
  const pair = [verse('Mark 11:25', 0.5), verse('Mark 11:26', 0.49)];
  check('a corroborated pair says nothing on one window', t.observe(pair, 0).length === 0);
  check('and speaks on the second', t.observe(pair, 5000).length === 2, 'expected both');
}

{
  // THE FAKE-CORROBORATION CASE, found by the corpus the day agreement
  // shipped: Revelation 3:6, 3:13 and 3:22 are the same sentence, and all
  // three reached the top ten by voting for each other.
  const t = new ThematicTracker();
  const refrain = 'He that hath an ear, let him hear what the Spirit saith unto the churches.';
  const echo = [
    { ...verse('Revelation 3:6', 0.55), text: refrain },
    { ...verse('Revelation 3:13', 0.54), text: refrain },
    { ...verse('Revelation 3:22', 0.53), text: refrain },
  ];
  check('one sentence repeated three times is not three votes', t.observe(echo, 0).length === 0);
  check('and still is not on a second window', t.observe(echo, 5000).length === 0);
  check(
    'it has to persist like any other lone verse',
    t.observe(echo, 10000).length === 3,
    'expected all three only after three windows',
  );
}
{
  // The counterpart, so the duplicate rule cannot quietly swallow real
  // agreement: three verses of one chapter that genuinely say different
  // things still speak at once.
  const t = new ThematicTracker();
  const distinct = [
    { ...verse('Matthew 6:14', 0.47), text: 'For if ye forgive men their trespasses, your heavenly Father will also forgive you' },
    { ...verse('Matthew 6:15', 0.46), text: 'But if ye forgive not men their trespasses, neither will your Father forgive yours' },
    { ...verse('Matthew 6:12', 0.44), text: 'And forgive us our debts, as we forgive our debtors' },
  ];
  check(
    'three genuinely different verses of one chapter still speak at once',
    t.observe(distinct, 0).length >= 1,
    refs(t.observe(distinct, 0)),
  );
}

// ── Coming back to a point ──────────────────────────────────────────────────
//
// A preacher makes a point, goes to an illustration, and returns to it minutes
// later. `forgetAfterMisses` deletes the streak in between, so without a
// memory the verse had to earn its evidence from scratch the second time and
// arrived just as late as the first.
{
  const t = new ThematicTracker();
  const trio = [verse('Matthew 6:14', 0.52), verse('Matthew 6:15', 0.5), verse('Matthew 6:12', 0.48)];
  const elsewhere = [verse('Genesis 1:1', 0.4)];

  check('the passage is shown while he is on it', t.observe(trio, 0).length === 3);
  // Two windows away is enough for the streaks to be forgotten entirely.
  t.observe(elsewhere, 5000);
  t.observe(elsewhere, 10000);
  check('and gone once he has left it', t.observe(elsewhere, 15000).some((x) => x.book === 'Matthew') === false);

  const back = t.observe(trio, 20000);
  check(
    'returning to it surfaces the same passage again at once',
    back.length === 3 && back[0].book === 'Matthew',
    refs(back),
  );
}
{
  // THE HONEST HALF: the head start is only for verses that actually reached
  // the screen. Crediting a verse that merely appeared once and never
  // qualified would make the engine more talkative, which is the failure this
  // whole design exists to fight.
  const t = new ThematicTracker();
  const lone = [verse('Habakkuk 2:4', 0.45)];
  const elsewhere = [verse('Genesis 1:1', 0.4)];
  check('a lone verse says nothing on its first window', t.observe(lone, 0).length === 0);
  t.observe(elsewhere, 5000);
  t.observe(elsewhere, 10000);
  check(
    'and gets NO head start on its return, having never been shown',
    t.observe(lone, 15000).length === 0,
    'expected silence',
  );
  check('it still has to hold like anything else', t.observe(lone, 20000).length === 0);
  check('and only then speaks', t.observe(lone, 25000).length === 1);
}
{
  const t = new ThematicTracker();
  const trio = [verse('Matthew 6:14', 0.52), verse('Matthew 6:15', 0.5), verse('Matthew 6:12', 0.48)];
  t.observe(trio, 0);
  check('what was shown is remembered', t.shownCount === 3, String(t.shownCount));
  t.reset();
  check('and a new sermon remembers nothing', t.shownCount === 0, String(t.shownCount));
  const after = t.observe([verse('Matthew 6:14', 0.52)], 5000);
  check('so a verse from the last sermon earns its place again', after.length === 0, refs(after));
}

// ── The defaults are the decision ───────────────────────────────────────────
// Evidence, not windows — see TRACKER_DEFAULTS for the measurements that
// decided it. These assertions exist so changing the engine's central idea is
// a deliberate act with a failing test, not a tidy-up.
check('three units of evidence is the bar', TRACKER_DEFAULTS.minEvidence === 3);
check('and duration is no longer the gate', TRACKER_DEFAULTS.minWindowsHeld === 1);
check('three pills is the ceiling', TRACKER_DEFAULTS.maxSuggestions === 3);
check('one window of absence is forgiven', TRACKER_DEFAULTS.forgetAfterMisses === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
