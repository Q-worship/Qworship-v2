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
const reply = (verses: unknown, theme: unknown = 'Forgiving others') => JSON.stringify({ theme, verses });

console.log('\nWhat a reply may do');
{
  const v = parseVerdict(reply([{ number: 2, confidence: 71 }, { number: 11, confidence: 93 }, { number: 1, confidence: 88 }]), list)!;
  check('verses come back highest confidence first', v.verses.map((x) => x.confidence).join() === '93,88,71');
  check('and the reference is ours, looked up by number', v.verses[0].candidate === list[10]);
  check('the theme is carried', v.theme === 'Forgiving others');

  const invented = parseVerdict(reply([{ number: 99, confidence: 95 }, { number: 0, confidence: 95 }, { number: 1.5, confidence: 95 }, { reference: 'John 3:16', confidence: 99 }]), list)!;
  check('a verse that was not retrieved cannot come back', invented.verses.length === 0);
  check('the same verse twice is one row', parseVerdict(reply([{ number: 1, confidence: 90 }, { number: 1, confidence: 80 }]), list)!.verses.length === 1);
  check('never more than three', parseVerdict(reply([1, 2, 3, 4, 5].map((number) => ({ number, confidence: 80 }))), list)!.verses.length === 3);
  check('a weak verse is not shown', parseVerdict(reply([{ number: 1, confidence: MIN_CONFIDENCE - 1 }]), list)!.verses.length === 0);
  check('confidence never exceeds 100', parseVerdict(reply([{ number: 1, confidence: 140 }]), list)!.verses[0].confidence === 100);
  check('a non-numeric confidence is dropped', parseVerdict(reply([{ number: 1, confidence: 'high' }, null]), list)!.verses.length === 0);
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
