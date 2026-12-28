import fs from 'fs';
import path from 'path';
import { kjvQuoteIndex, normalizeQuoteText } from '../src/modules/bible/handsfreeBible/kjvQuoteIndex.js';
import {
  replaySermon,
  verifySuggestion,
  corroboratedByCitation,
  WINDOW_WORDS,
  HISTORY_WORDS,
} from '../src/modules/bible/handsfreeBible/quoteReplay.js';

/**
 * The shipped quote matcher, exercised for the first time.
 *
 * It needs no database and no server — the KJV is bundled JSON — so there was
 * never a reason for this not to exist. Quote mode has been in production
 * since before any transcript was stored, and nothing has ever asserted that
 * it finds John 3:16 in "for God so loved the world".
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

console.log('');
await kjvQuoteIndex.ensureBuilt();

const ref = (text: string) => {
  const c = kjvQuoteIndex.match(normalizeQuoteText(text));
  return c ? `${c.book} ${c.chapter}:${c.verse}${c.verseEnd ? `-${c.verseEnd}` : ''}` : null;
};

// ── It finds what it is read ────────────────────────────────────────────────
check(
  'the most quoted verse in English resolves',
  ref('for god so loved the world that he gave his only begotten son') === 'John 3:16',
  String(ref('for god so loved the world that he gave his only begotten son')),
);
check(
  'the lord is my shepherd resolves to Psalm 23',
  ref('the lord is my shepherd i shall not want')?.startsWith('Psalms 23:1') === true,
  String(ref('the lord is my shepherd i shall not want')),
);
check(
  'a verse read from its middle still resolves',
  ref('that whosoever believeth in him should not perish but have everlasting life') === 'John 3:16',
  String(ref('that whosoever believeth in him should not perish but have everlasting life')),
);
check(
  'transcription without punctuation or capitals resolves',
  ref('i can do all things through christ which strengtheneth me') === 'Philippians 4:13',
  String(ref('i can do all things through christ which strengtheneth me')),
);

// ── It declines when it should ──────────────────────────────────────────────
// The engine earns its trust by being quiet, so silence on ordinary preaching
// matters as much as a hit on scripture.
check(
  'ordinary speech produces nothing',
  ref('good morning church it is wonderful to see all of you here today') === null,
  String(ref('good morning church it is wonderful to see all of you here today')),
);
check(
  'too few words produce nothing',
  ref('for god so') === null,
  String(ref('for god so')),
);
check(
  'a bare citation is not a quotation',
  ref('turn with me to the book of john chapter three verse sixteen') === null,
  String(ref('turn with me to the book of john chapter three verse sixteen')),
);

// ── Spans ───────────────────────────────────────────────────────────────────
const span = kjvQuoteIndex.match(
  normalizeQuoteText(
    'for god so loved the world that he gave his only begotten son that whosoever believeth in him should not perish but have everlasting life for god sent not his son into the world to condemn the world',
  ),
);
check(
  'a quote running into the next verse is reported as a span',
  span?.verseEnd !== undefined,
  span ? `${span.book} ${span.chapter}:${span.verse}-${span.verseEnd ?? '?'}` : 'no match',
);

// ── Self-verification ───────────────────────────────────────────────────────
const johnMatch = kjvQuoteIndex.match(
  normalizeQuoteText('for god so loved the world that he gave his only begotten son'),
)!;
check('a real match verifies against its own verse text', verifySuggestion(johnMatch));
check(
  'a match whose words are not in the verse fails verification',
  verifySuggestion({ ...johnMatch, matchedText: 'words that are plainly not in this verse' }) === false,
);
check(
  'an empty matchedText fails verification rather than passing vacuously',
  verifySuggestion({ ...johnMatch, matchedText: '' }) === false,
);

// ── Replay ──────────────────────────────────────────────────────────────────
const sermon = [
  { text: 'Good morning church, it is good to see you all today.' },
  { text: 'Let us consider what the gospel says about love.' },
  { text: 'For God so loved the world, that he gave his only begotten Son,' },
  { text: 'that whosoever believeth in him should not perish, but have everlasting life.' },
  { text: 'That is the heart of it. Let us pray.' },
];
const suggestions = replaySermon(sermon);
check(
  'a replayed sermon surfaces the verse that was read aloud',
  suggestions.some((s) => s.candidate.book === 'John' && s.candidate.chapter === 3 && s.candidate.verse === 16),
  suggestions.map((s) => `${s.candidate.book} ${s.candidate.chapter}:${s.candidate.verse}`).join(', ') || 'none',
);
check(
  'reading one verse over two utterances is not counted twice',
  suggestions.filter((s) => s.candidate.verse === 16 && s.candidate.book === 'John').length === 1,
  String(suggestions.filter((s) => s.candidate.verse === 16).length),
);
check(
  'a sermon with no scripture in it surfaces nothing',
  replaySermon([
    { text: 'Good morning and welcome to the ten oclock service.' },
    { text: 'The youth group meets on Wednesday evening in the hall.' },
  ]).length === 0,
);
check(
  'every replayed suggestion carries where in the sermon it happened',
  suggestions.every((s) => Number.isInteger(s.segmentIndex) && Number.isInteger(s.wordOffset)),
);

// ── Corroboration ───────────────────────────────────────────────────────────
check(
  'a suggestion is corroborated by a spoken citation of the same chapter',
  corroboratedByCitation(johnMatch, [{ book: 'John', chapter: 3 }]),
);
check(
  'a different chapter does not corroborate',
  corroboratedByCitation(johnMatch, [{ book: 'John', chapter: 4 }]) === false,
);
check(
  'no citations at all does not corroborate',
  corroboratedByCitation(johnMatch, []) === false,
);

// ── Drift guard ─────────────────────────────────────────────────────────────
// The replay's window sizes are copies of constants declared inside the socket
// handler, which cannot be imported. If the live ones change, the replay stops
// measuring what production does -- silently, and in a way no other test here
// would notice. So read the source.
const socket = fs.readFileSync(
  path.join(import.meta.dirname, '../src/modules/bible/audio.socket.ts'),
  'utf-8',
);
const liveValue = (name: string) => Number(socket.match(new RegExp(`${name}\\s*=\\s*(\\d+)`))?.[1]);
check(
  `replay WINDOW_WORDS (${WINDOW_WORDS}) still matches live QUOTE_WINDOW_WORDS`,
  liveValue('QUOTE_WINDOW_WORDS') === WINDOW_WORDS,
  `live is ${liveValue('QUOTE_WINDOW_WORDS')}`,
);
check(
  `replay HISTORY_WORDS (${HISTORY_WORDS}) still matches live QUOTE_HISTORY_WORDS`,
  liveValue('QUOTE_HISTORY_WORDS') === HISTORY_WORDS,
  `live is ${liveValue('QUOTE_HISTORY_WORDS')}`,
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
