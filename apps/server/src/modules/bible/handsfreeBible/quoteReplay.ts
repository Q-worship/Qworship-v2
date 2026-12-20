import { kjvQuoteIndex, normalizeQuoteText, type QuoteCandidate } from "./kjvQuoteIndex.js";

/**
 * Replays stored transcripts through the live quote matcher.
 *
 * Quote mode has shipped unmeasured: with no transcript ever stored there was
 * nothing to run it against, so its real precision has never been checked.
 * There are now 572 sermons. This is the harness that reads them.
 *
 * The constants below are COPIES of the live ones in audio.socket.ts, not
 * imports, because they are declared inside the socket handler. They must be
 * kept in step, which `pnpm test:quote` enforces by reading audio.socket.ts
 * and comparing the numbers: drift here would silently stop the replay
 * measuring what production does.
 *
 * WHAT THIS REPLAY IS NOT. Live, `runQuoteMatch` fires on every Deepgram
 * PARTIAL as well as on the final wording, so the live engine sees windows
 * mid-utterance that a stored transcript cannot reproduce — only finalised
 * utterances are persisted. A replay therefore sees fewer, later windows than
 * production does: it can miss a suggestion the live path would have made
 * from a partial, and it never reproduces one made from a half-heard phrase.
 * It is a faithful replay of the FINAL wording, which is the wording any
 * suggestion is ultimately judged on, and it is honest about the rest.
 */

/** Live: QUOTE_WINDOW_WORDS. */
export const WINDOW_WORDS = 20;
/** Live: QUOTE_HISTORY_WORDS. */
export const HISTORY_WORDS = 40;

export interface ReplaySegment {
  text: string;
  at?: Date | string;
}

export interface Suggestion {
  candidate: QuoteCandidate;
  /** Index of the segment whose window produced it. */
  segmentIndex: number;
  /** Words into the sermon, so a suggestion can be placed in time. */
  wordOffset: number;
}

/**
 * Every suggestion the matcher would have made over one sermon.
 *
 * Repeats are collapsed: reading one verse aloud produces a suggestion on
 * several consecutive windows as the words arrive, and counting each of those
 * as a separate suggestion would flatter the engine's volume and tell us
 * nothing. A verse is counted again only after `repeatGapSegments` utterances
 * without it, which is the replay's stand-in for the client's 45s pill TTL.
 */
export function replaySermon(
  segments: ReplaySegment[],
  { repeatGapSegments = 8 }: { repeatGapSegments?: number } = {},
): Suggestion[] {
  const out: Suggestion[] = [];
  const lastSeenAt = new Map<string, number>();
  let banked: string[] = [];
  let wordOffset = 0;

  segments.forEach((segment, segmentIndex) => {
    const words = normalizeQuoteText(segment.text ?? "");
    const window = [...banked, ...words].slice(-WINDOW_WORDS);
    const candidate = kjvQuoteIndex.match(window);

    if (candidate) {
      const key = `${candidate.book} ${candidate.chapter}:${candidate.verse}`;
      const previous = lastSeenAt.get(key);
      if (previous === undefined || segmentIndex - previous > repeatGapSegments) {
        out.push({ candidate, segmentIndex, wordOffset });
      }
      lastSeenAt.set(key, segmentIndex);
    }

    // Mirrors commitQuoteWords: the final wording is banked after the run.
    banked = [...banked, ...words].slice(-HISTORY_WORDS);
    wordOffset += words.length;
  });

  return out;
}

/**
 * Whether a suggestion's own evidence holds up.
 *
 * Pure, and needs no labels: the matcher claims N consecutive words matched
 * the verse in order, and the verse text comes back with the candidate, so the
 * claim can simply be checked. A failure means the run length was reached
 * without the words actually being there — 32-bit FNV over ~530k shingles has
 * perhaps thirty colliding pairs, and a collision inflates a run on a diagonal
 * that no real text supports.
 *
 * This is not precision. A suggestion can be verified and still be the wrong
 * verse (the same phrase occurs in Kings and Chronicles), and it can be the
 * right verse while the preacher was not reading at all. It is the floor:
 * evidence that is not even self-consistent cannot be right except by luck.
 */
export function verifySuggestion(candidate: QuoteCandidate): boolean {
  const matched = normalizeQuoteText(candidate.matchedText);
  if (matched.length === 0) return false;
  const verse = normalizeQuoteText(candidate.text);
  for (let start = 0; start + matched.length <= verse.length; start++) {
    let all = true;
    for (let i = 0; i < matched.length; i++) {
      if (verse[start + i] !== matched[i]) {
        all = false;
        break;
      }
    }
    if (all) return true;
  }
  return false;
}

/**
 * Whether a spoken citation anywhere in the sermon names the same chapter.
 *
 * A weak corroboration, deliberately described as such. Preachers quote
 * without citing and cite without quoting, so neither direction is ground
 * truth — but a suggestion of Romans 8 in a sermon that said "Romans chapter
 * eight" out loud is likelier right than one from nowhere, and the share of
 * suggestions with that backing is a number worth watching between changes.
 */
export function corroboratedByCitation(
  candidate: QuoteCandidate,
  references: Array<{ book: string; chapter: number }>,
): boolean {
  return references.some(
    (r) => r.book?.toLowerCase() === candidate.book.toLowerCase() && r.chapter === candidate.chapter,
  );
}
