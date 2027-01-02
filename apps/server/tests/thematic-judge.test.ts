import { parseVerdict, MIN_CONFIDENCE, type ThematicJudge } from '../src/modules/bible/semantic/thematicJudge.js';
import { ThematicEngine, THEMATIC_STRIDE_WORDS } from '../src/modules/bible/semantic/thematicEngine.js';
import type { RankedCandidate } from '../src/modules/bible/semantic/thematicTracker.js';

/**
 * The AI judge's rules, with no AI: what a reply may and may not do, and what
 * the engine shows when the reply is late, missing or empty.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};
const verse = (book: string, chapter: number, v: number, text: string, score = 0.5): RankedCandidate =>
  ({ book, chapter, verse: v, text, score });
const refs = (out: RankedCandidate[]) => out.map((s) => `${s.book} ${s.chapter}:${s.verse}`).join(', ');
const speech = (n: number) => Array(n).fill('word').join(' ');

// Three distinct verses of one chapter clear the tracker's gate in one window.
const list = [
  verse('Matthew', 6, 14, 'if ye forgive men their trespasses', 0.55),
  verse('Matthew', 6, 15, 'neither will your father pardon you also', 0.54),
  verse('Matthew', 6, 12, 'and release us from our debts today', 0.53),
  ...Array.from({ length: 7 }, (_, i) => verse('Numbers', i + 1, 1, `census line number ${i} here`, 0.4)),
  verse('Colossians', 3, 13, 'forbearing one another and forgiving', 0.3),
];
/** The nth verse on the list, as the model would name it. */
const ref = (n: number) => refs([list[n - 1]]);
const reply = (verses: unknown, theme: unknown = 'Forgiving others') => JSON.stringify({ theme, verses });

console.log('\nWhat a reply may do');
{
  const v = parseVerdict(reply([{ reference: ref(2), confidence: 71 }, { reference: ref(11), confidence: 93 }, { reference: ref(1), confidence: 88 }]), list)!;
  check('verses come back highest confidence first', v.verses.map((x) => x.confidence).join() === '93,88,71');
  check('and the reference is ours, looked up on the list', v.verses[0].candidate === list[10]);
  check('the theme is carried', v.theme === 'Forgiving others');

  const invented = parseVerdict(reply([{ number: 1, confidence: 95 }, { reference: 'Matthew 6', confidence: 95 }, { reference: 'John 3:16', confidence: 99 }]), list)!;
  check('a verse that was not retrieved cannot come back', invented.verses.length === 0);
  const psalm = [verse('Psalms', 56, 3, 'what time i am afraid')];
  check('"Psalm" finds "Psalms"', parseVerdict(reply([{ reference: 'psalm  56:3', confidence: 90 }]), psalm)!.verses[0]?.candidate === psalm[0]);
  check('the same verse twice is one row', parseVerdict(reply([{ reference: ref(1), confidence: 90 }, { reference: ref(1), confidence: 80 }]), list)!.verses.length === 1);
  check('never more than three', parseVerdict(reply([1, 2, 3, 4, 5].map((n) => ({ reference: ref(n), confidence: 80 }))), list)!.verses.length === 3);
  check('a weak verse is not shown', parseVerdict(reply([{ reference: ref(1), confidence: MIN_CONFIDENCE - 1 }]), list)!.verses.length === 0);
  check('confidence never exceeds 100', parseVerdict(reply([{ reference: ref(1), confidence: 140 }]), list)!.verses[0].confidence === 100);
  check('a non-numeric confidence is dropped', parseVerdict(reply([{ reference: ref(1), confidence: 'high' }, null]), list)!.verses.length === 0);
  check('choosing nothing is an answer, not a failure', parseVerdict(reply([]), list) !== null);
  check('a reply that is not JSON is no answer', parseVerdict('Sure! Here you go', list) === null);
  check('nor is JSON of the wrong shape', parseVerdict('{"theme":"x"}', list) === null && parseVerdict('null', list) === null);
  check('a runaway theme is cut short', parseVerdict(reply([], 'x'.repeat(500)), list)!.theme.length <= 48);
}

console.log('\nWhat the engine shows');
const engineWith = (judge?: ThematicJudge, search = async () => list) => new ThematicEngine({ judge, search });
{
  let calls = 0, poolSize = 0;
  const engine = engineWith(async (_s, pool) => {
    calls++; poolSize = pool.length;
    return { theme: 'Forgiving others', verses: [{ candidate: list[10], confidence: 95 }, { candidate: list[0], confidence: 82 }] };
  });
  const out = await engine.observeUtterance(speech(24), 0);
  check('the judge can raise a verse the tracker never shortlisted', refs(out) === 'Colossians 3:13, Matthew 6:14', refs(out));
  check('with its confidence', out[0].confidence === 95);
  check('and names the theme', engine.theme === 'Forgiving others');
  check('it is offered the wider list', poolSize === list.length, String(poolSize));
  await engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  check('an unchanged set is not paid for twice', calls === 1, String(calls));
}
{
  let calls = 0;
  const engine = engineWith(async () => { calls++; return null; });
  const out = await engine.observeUtterance(speech(24), 0);
  check('no answer falls back to the engine\'s own verses', out.length === 3 && refs(out).startsWith('Matthew 6:14'), refs(out));
  check('with no confidence invented', out.every((s) => s.confidence === null));
  check('and no theme', engine.theme === '');
  await engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  check('and it is asked again next window', calls === 2, String(calls));
}
{
  const engine = engineWith(async () => ({ theme: 'Census', verses: [] }));
  const out = await engine.observeUtterance(speech(24), 0);
  check('the judge may overrule the tracker into silence', out.length === 0);
  check('and an empty panel has no theme', engine.theme === '');
}
{
  const out = await engineWith().observeUtterance(speech(24), 0);
  check('without a judge nothing is scored', out.length === 3 && out.every((s) => s.confidence === null));
}
{
  let calls = 0;
  const engine = engineWith(async () => { calls++; return null; }, async () => [list[5]]);
  await engine.observeUtterance(speech(24), 0);
  check('the AI is not asked until the tracker has something', calls === 0);
}
{
  // The first judgement is slow; the subject changes while it is out.
  const other = [verse('Psalms', 55, 4, 'my heart is sore pained', 0.5), verse('Psalms', 55, 5, 'fearfulness and trembling came', 0.5), verse('Psalms', 55, 22, 'cast thy burden upon him', 0.5)];
  let release!: () => void;
  const slow = new Promise<void>((r) => { release = r; });
  let searches = 0, asked = 0;
  const engine = engineWith(async (_s, pool) => {
    if (asked++ === 0) await slow;
    return { theme: pool[0].book, verses: [{ candidate: pool[0], confidence: 90 }] };
  }, async () => (searches++ === 0 ? list : other));
  const first = engine.observeUtterance(speech(24), 0);
  await new Promise((r) => setTimeout(r, 0));
  await engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  release();
  const late = await first;
  check('a late judgement cannot overwrite a newer one', refs(late) === 'Psalms 55:4' && engine.theme === 'Psalms', refs(late));
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { open, wait }; };
{
  // Prayer begins while the judge is still thinking about the teaching.
  const { open, wait } = gate();
  let searches = 0;
  const engine = engineWith(async () => { await wait; return { theme: 'Forgiving others', verses: [{ candidate: list[0], confidence: 90 }] }; },
    async () => (searches++ === 0 ? list : [verse('1 Thessalonians', 1, 2, 'we give thanks', 0.75)]));
  const first = engine.observeUtterance(speech(24), 0);
  await tick();
  await engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  open();
  check('a skipped window does not cost the answer before it', refs(await first) === 'Matthew 6:14');
}
{
  const { open, wait } = gate();
  const engine = engineWith(async () => { await wait; return { theme: 'Old', verses: [{ candidate: list[0], confidence: 90 }] }; });
  const first = engine.observeUtterance(speech(24), 0);
  await tick();
  engine.reset();
  open();
  check('an answer from before a reset is dropped', (await first).length === 0 && engine.theme === '');
}

console.log('\nJudging early');
{
  const lone = [list[5]];
  const answers = [
    { theme: 'Census', verses: [{ candidate: list[5], confidence: 90 }, { candidate: list[6], confidence: 84 }] },
    null,
    { theme: 'Census', verses: [{ candidate: list[5], confidence: 84 }] },
  ];
  let n = 0;
  // A gate the tracker cannot reach, so every window takes the early path.
  const engine = new ThematicEngine({ judge: async () => answers[n++], search: async () => lone, earlyConfidence: 85, minWindowsHeld: 99 });
  const next = () => engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  const out = await engine.observeUtterance(speech(16), 0);
  check('a sure answer shows on the opening sentence', out.length === 1 && out[0].confidence === 90);
  check('while it shows, the next window is not paid for', (await next()).length === 1 && n === 1);
  const kept = await next();
  check('no answer leaves what is on screen', n === 2 && kept.length === 1 && engine.theme === 'Census');
  await next();
  const unsure = await next();
  check('an unsure answer shows nothing', unsure.length === 0);
}

console.log('\nWhen the AI stops answering');
{
  // Judged verses on one subject, then the AI goes quiet and the subject moves.
  const other = [verse('Psalms', 55, 4, 'my heart is sore pained', 0.5), verse('Psalms', 55, 5, 'fearfulness and trembling came', 0.5), verse('Psalms', 55, 22, 'cast thy burden upon him', 0.5)];
  let found = list, answering = true;
  const engine = new ThematicEngine({
    judge: async (_s, pool) => (answering ? { theme: 'T', verses: [{ candidate: pool[0], confidence: 90 }] } : null),
    search: async () => found,
    earlyConfidence: 85,
  });
  const next = () => engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  await engine.observeUtterance(speech(24), 0);
  answering = false;
  found = other;
  check('one missed answer keeps the judged verses', refs(await next()) === 'Matthew 6:14');
  const fallback = await next();
  check('a second shows the engine\'s own for the new subject', fallback.length === 3 && fallback.every((s) => s.book === 'Psalms'), refs(fallback));
  check('unscored and unnamed', fallback.every((s) => s.confidence === null) && engine.theme === '');
  answering = true;
  const back = await next();
  check('and the AI takes over again when it returns', back.length === 1 && back[0].confidence === 90 && engine.theme === 'T', refs(back));
}
{
  // The same, but the new speech gives the tracker nothing to fall back on.
  let answering = true;
  const engine = new ThematicEngine({
    judge: async (_s, pool) => (answering ? { theme: 'T', verses: [{ candidate: pool[0], confidence: 90 }] } : null),
    search: async () => [list[5]],
    earlyConfidence: 85,
    minWindowsHeld: 99,
  });
  const next = () => engine.observeUtterance(speech(THEMATIC_STRIDE_WORDS), 8000);
  await engine.observeUtterance(speech(16), 0);
  answering = false;
  let out = await next();
  for (let i = 0; i < 3; i++) out = await next();
  check('with nothing to fall back on, old verses are let go', out.length === 0 && engine.theme === '', refs(out));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
