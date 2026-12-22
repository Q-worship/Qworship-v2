/**
 * WHEN to speak — the hard half of contextual suggestion.
 *
 * A similarity search has an answer every single window: the preacher is
 * always talking about something, so the engine always has a nearest verse.
 * Quote mode earns its trust by being quiet and nearly always right; a
 * thematic engine that speaks constantly gets ignored however often it is
 * right, and it would take quote mode's credibility with it, because trust is
 * shared across one panel.
 *
 * So scoring is not the trigger. STABILITY is: a verse surfaces only once it
 * has stayed near the top across several consecutive windows of speech. A
 * verse that appears because one sentence glanced off it falls away; one the
 * preacher keeps circling comes up.
 *
 * This is the same shape as the engine already shipped. Quote mode's
 * confidence is run length — consecutive WORDS matched in order — and this is
 * consecutive WINDOWS held. Evidence accumulates, confidence follows, in both.
 *
 * Deliberately PURE, and deliberately free of the theme hierarchy. The
 * hierarchy's job was to supply this trigger via depth-held-steady; stability
 * of the answer approximates it without committing anyone to a position on how
 * Scripture is organised. If this is enough, the taxonomy becomes an
 * improvement to something that works rather than a decision blocking the
 * start. If it is not, the tree is then justified by evidence.
 */

/** A verse the search returned for one window, before any decision is made. */
export interface RankedCandidate {
  book: string;
  chapter: number;
  verse: number;
  text: string;
  score: number;
}

/** A candidate that has earned its place on screen. */
export interface ThematicSuggestion extends RankedCandidate {
  /** Consecutive windows this verse has held near the top. */
  windowsHeld: number;
  /** Milliseconds since it was first seen, for "held 40s" on the pill. */
  heldMs: number;
}

export interface TrackerOptions {
  /** How many of each window's results are considered "near the top". */
  topK?: number;
  /** Consecutive windows a verse must hold before it may surface. */
  minWindowsHeld?: number;
  /** A verse below this similarity is not evidence of anything. */
  minScore?: number;
  /** Windows a verse may be absent before its streak is forgotten. */
  forgetAfterMisses?: number;
  /** Most pills shown at once. Three, by the panel's design. */
  maxSuggestions?: number;
}

export const TRACKER_DEFAULTS: Required<TrackerOptions> = {
  // Wider than what is shown: a verse should be able to hover in fourth place
  // for a while and still build a streak, or nothing but the single nearest
  // verse could ever qualify.
  topK: 8,
  // Three windows of speech is roughly half a minute of the same subject.
  // Below this the engine is reacting to sentences; above it, it is too slow
  // to be useful before the preacher moves on.
  minWindowsHeld: 3,
  // Measured against the corpus: "worry and anxiety" scores 0.44 on
  // Philippians 4:6 and 0.08 on Psalm 23, so a real thematic hit sits far
  // above this and an incidental one does not.
  minScore: 0.25,
  // One window's absence is a sentence of digression, not a change of
  // subject. Preachers circle back, and a streak that resets on every aside
  // would never reach three.
  forgetAfterMisses: 1,
  maxSuggestions: 3,
};

interface Streak {
  candidate: RankedCandidate;
  windowsHeld: number;
  misses: number;
  firstSeenAt: number;
  /** The best score seen during the streak; ordering uses this, not the last. */
  bestScore: number;
}

const keyOf = (c: Pick<RankedCandidate, "book" | "chapter" | "verse">) =>
  `${c.book} ${c.chapter}:${c.verse}`;

/**
 * Accumulates evidence across windows and decides what may be shown.
 *
 * One instance per live session. `observe` is called once per window of speech
 * and returns what should be on screen NOW — which is usually nothing, and
 * that is the point.
 */
export class ThematicTracker {
  private readonly options: Required<TrackerOptions>;
  private streaks = new Map<string, Streak>();

  constructor(options: TrackerOptions = {}) {
    this.options = { ...TRACKER_DEFAULTS, ...options };
  }

  /** Forget everything — a new sermon, or the operator cleared the panel. */
  reset(): void {
    this.streaks.clear();
  }

  /**
   * Take one window's ranked results; return what has earned the screen.
   *
   * `now` is injected so a replay over stored sermons can use each utterance's
   * own timestamp rather than wall clock.
   */
  observe(ranked: RankedCandidate[], now: number = Date.now()): ThematicSuggestion[] {
    const { topK, minScore, minWindowsHeld, forgetAfterMisses, maxSuggestions } = this.options;

    const considered = ranked
      .filter((c) => c.score >= minScore)
      .slice(0, topK);
    const seen = new Set(considered.map(keyOf));

    for (const candidate of considered) {
      const key = keyOf(candidate);
      const streak = this.streaks.get(key);
      if (streak) {
        streak.windowsHeld += 1;
        streak.misses = 0;
        streak.candidate = candidate;
        streak.bestScore = Math.max(streak.bestScore, candidate.score);
      } else {
        this.streaks.set(key, {
          candidate,
          windowsHeld: 1,
          misses: 0,
          firstSeenAt: now,
          bestScore: candidate.score,
        });
      }
    }

    // Age out anything this window did not mention.
    for (const [key, streak] of this.streaks) {
      if (seen.has(key)) continue;
      streak.misses += 1;
      if (streak.misses > forgetAfterMisses) this.streaks.delete(key);
    }

    return [...this.streaks.values()]
      .filter((s) => s.windowsHeld >= minWindowsHeld && s.misses === 0)
      // Held longest first, because duration is the confidence signal; score
      // only breaks ties. Ordering by score would make this a similarity
      // search with extra steps.
      .sort((a, b) => b.windowsHeld - a.windowsHeld || b.bestScore - a.bestScore)
      .slice(0, maxSuggestions)
      .map((s) => ({
        ...s.candidate,
        score: s.bestScore,
        windowsHeld: s.windowsHeld,
        heldMs: Math.max(0, now - s.firstSeenAt),
      }));
  }

  /** How many verses are currently building evidence. Diagnostics only. */
  get tracked(): number {
    return this.streaks.size;
  }
}
