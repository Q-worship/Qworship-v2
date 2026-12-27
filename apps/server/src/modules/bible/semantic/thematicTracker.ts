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
  /**
   * Evidence a verse must accumulate before it may surface.
   *
   * Evidence is NOT the same as windows held, and that difference is the
   * engine's central idea. See `minEvidence` in TRACKER_DEFAULTS.
   */
  minEvidence?: number;
  /** Consecutive windows a verse must hold before it may surface. */
  minWindowsHeld?: number;
  /** A verse below this similarity is not evidence of anything. */
  minScore?: number;
  /** Windows a verse may be absent before its streak is forgotten. */
  forgetAfterMisses?: number;
  /** Most pills shown at once. Three, by the panel's design. */
  maxSuggestions?: number;
}

/**
 * How a window's candidates are grouped to find agreement.
 *
 * Chapter, because that is the unit a passage lives in: Matthew 18:21, 18:22
 * and 18:35 are one story about forgiveness, and three separate hits on it are
 * three independent votes for the same subject rather than three coincidences.
 */
const passageOf = (c: Pick<RankedCandidate, "book" | "chapter">) => `${c.book} ${c.chapter}`;

/**
 * Agreement must come from verses that actually SAY different things.
 *
 * Revelation 3:6, 3:13 and 3:22 are the same sentence — "He that hath an ear,
 * let him hear what the Spirit saith unto the churches" — and chapter-level
 * grouping counted them as three independent votes. They are one sentence
 * counted three times, which is precisely the fake corroboration this gate
 * exists to refuse. The corpus found them: all three reached the top ten after
 * agreement first shipped. Psalm 136's "for his mercy endureth for ever" and
 * the repeated refrains of Revelation 2-3 are the same hazard.
 *
 * Compared on words rather than embeddings because the tracker is pure and
 * must stay so: it is handed text, and a set overlap is enough to catch
 * verbatim and near-verbatim repetition, which is the only case that matters.
 */
const WORD_OVERLAP_SAME = 0.8;

const wordSetOf = (text: string): Set<string> =>
  new Set(
    (text ?? "")
      .toLowerCase()
      .replace(/[^a-z\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean),
  );

/**
 * Below this many words, two verses are never called duplicates.
 *
 * "Jesus wept" and "He died" share no words and mean something close; four
 * words is not enough text to judge either way, and the cost of guessing wrong
 * is asymmetric — wrongly merging two short verses silently removes real
 * agreement, while wrongly keeping them costs one vote.
 */
const MIN_WORDS_TO_COMPARE = 4;

function nearlyTheSame(a: Set<string>, b: Set<string>): boolean {
  if (a.size < MIN_WORDS_TO_COMPARE || b.size < MIN_WORDS_TO_COMPARE) return false;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  // Jaccard, so a short verse inside a long one is not called a duplicate.
  return shared / (a.size + b.size - shared) >= WORD_OVERLAP_SAME;
}

/**
 * Votes per passage, counting each DISTINCT thing said only once.
 *
 * Exported so `tune:thematic` measures agreement the same way the tracker
 * counts it rather than reimplementing the rule. That is not hypothetical: the
 * harness DID carry its own copy, counting raw same-chapter members, and so
 * reported agreement the engine would have refused — Revelation 3's three
 * identical verses scoring 3 where the tracker scores 1.
 */
export function passageVotes(candidates: RankedCandidate[]): Map<string, number> {
  const distinctByPassage = new Map<string, Array<Set<string>>>();
  for (const candidate of candidates) {
    const passage = passageOf(candidate);
    const seen = distinctByPassage.get(passage) ?? [];
    const words = wordSetOf(candidate.text);
    if (!seen.some((other) => nearlyTheSame(words, other))) seen.push(words);
    distinctByPassage.set(passage, seen);
  }
  const votes = new Map<string, number>();
  for (const [passage, texts] of distinctByPassage) votes.set(passage, texts.length);
  return votes;
}

export const TRACKER_DEFAULTS: Required<TrackerOptions> = {
  // Wider than what is shown: a verse should be able to hover in fourth place
  // for a while and still build a streak, or nothing but the single nearest
  // verse could ever qualify.
  topK: 8,
  // Evidence needed to speak. A window supplies between 1 and 3 of it,
  // depending on how many of its top candidates AGREE.
  //
  // THIS IS THE ENGINE'S CENTRAL IDEA, and it replaced counting windows
  // because counting windows could not be made to work. Measured over four
  // scripts, the largest same-chapter group among a window's top 8:
  //
  //     forgiveness teaching     2.17 mean, a group of 2+ in 10 of 12 windows
  //     worship / prayer         1.33 mean,                  2 of 6
  //     anxiety teaching         1.30 mean,                  2 of 10
  //
  // Agreement separates speech the engine has a confident answer for from
  // speech it does not -- which neither the similarity score (right and wrong
  // both 0.46-0.54) nor the profile shape (z 6.4-7.0 everywhere) could do.
  //
  // It buys SPEED as well as reliability, which is why it is worth more than a
  // threshold. Three verses from Matthew 6 in one window is three votes at
  // once, so a confident subject surfaces on the FIRST window -- about 24
  // words -- where duration-counting needed two or three windows no matter how
  // obvious the answer. A lone verse with no corroboration still has to hold
  // for three windows, which is the old behaviour for the old reason.
  //
  // It also silences anxiety teaching, and that is correct rather than a loss:
  // retrieval genuinely has no confident answer there (Philippians 4:6 at rank
  // 35 of 60), so scattered singletons are an accurate report of low
  // confidence. Silence beats Psalms 34:11, "I will teach you the fear of the
  // LORD", offered to somebody preaching about panic attacks.
  minEvidence: 3,
  // Kept as a floor of 1: a verse must have been seen, which `minEvidence`
  // already implies. It exists so a caller can still demand duration on top of
  // agreement without reworking the gate.
  minWindowsHeld: 1,
  // Retained for the diagnostics and the pill's "held 40s", and no longer the
  // gate. Two windows, because the best verse MIGRATES while the theme stays put.
  //
  // Three was the original bar and the first live test showed what it costs.
  // Across a real forgiveness sermon the correct verses did appear -- Matthew
  // 6:14 at search ranks 2 then 3, Matthew 18:21 at 1 then 1 -- but each held
  // exactly TWO windows before the sermon moved from Peter's question to the
  // ledger to the unforgiving servant, and the top eight turned over
  // completely (0 of 8 survived one stride). Nothing cleared a gate of three,
  // so the panel showed Luke 16:5 after 288 words instead of a right answer
  // after 96.
  //
  // A sermon holds a SUBJECT for minutes and its nearest verse for seconds.
  // Three windows asks a single verse to do what only a theme does, which is
  // what the theme hierarchy in the design notes was for; two is what the
  // evidence supports without one.
  //
  // Note that raising `minScore` is not an alternative. Measured on the same
  // speech, right and wrong candidates both score 0.46-0.54, so the floor
  // cannot tell them apart -- 0.25 through 0.40 give identical output.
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

/**
 * Verses remembered per sermon, so the memory cannot grow without limit.
 *
 * Only verses that actually REACHED the screen are remembered, and a replayed
 * sermon surfaces a median of 259 of them, so this is roughly twice the
 * observed need. Oldest out first when it fills: the point of the memory is a
 * preacher circling back to a point he made minutes ago, not an hour ago.
 */
const SHOWN_MEMORY = 500;

interface Streak {
  candidate: RankedCandidate;
  /** Accumulated agreement, not a window count. See TRACKER_DEFAULTS. */
  evidence: number;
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
  /**
   * Verses already shown during THIS sermon, oldest first.
   *
   * A preacher does not make a point once and leave it. He makes it, moves to
   * an illustration, and comes back to it four minutes later — and until this
   * existed the engine had no memory of that at all: `forgetAfterMisses`
   * deletes a streak after two absent windows, so a verse returned to had to
   * earn its evidence again from zero, taking as long the second time as the
   * first.
   *
   * A verse in here gets a HEAD START when it reappears, not a free pass: it
   * must still be in the window's top candidates again. Only verses that
   * actually reached the screen are remembered — crediting something that
   * never qualified would just make the engine more talkative, which is the
   * failure this whole design has been fighting.
   */
  private shown = new Set<string>();

  constructor(options: TrackerOptions = {}) {
    this.options = { ...TRACKER_DEFAULTS, ...options };
  }

  /** Forget everything — a new sermon, or the operator cleared the panel. */
  reset(): void {
    this.streaks.clear();
    // A new sermon is a new question, so what the last one showed is not
    // evidence about this one.
    this.shown.clear();
  }

  /**
   * Take one window's ranked results; return what has earned the screen.
   *
   * `now` is injected so a replay over stored sermons can use each utterance's
   * own timestamp rather than wall clock.
   */
  observe(ranked: RankedCandidate[], now: number = Date.now()): ThematicSuggestion[] {
    const { topK, minScore, minEvidence, minWindowsHeld, forgetAfterMisses, maxSuggestions } =
      this.options;

    const considered = ranked
      .filter((c) => c.score >= minScore)
      .slice(0, topK);
    const seen = new Set(considered.map(keyOf));

    // How many DISTINCT things this window's candidates say about each
    // passage. A verse found alongside two of its neighbours is corroborated
    // three times over; a verse standing by itself is corroborated once; three
    // copies of one sentence are corroborated once, which is the point.
    const votes = passageVotes(considered);

    for (const candidate of considered) {
      const key = keyOf(candidate);
      // Capped at the gate: one window of agreement can be enough to speak,
      // but it can never bank MORE than enough and leave a verse permanently
      // qualified however far the sermon moves on.
      const gained = Math.min(votes.get(passageOf(candidate)) ?? 1, minEvidence);
      const streak = this.streaks.get(key);
      if (streak) {
        streak.evidence = Math.min(streak.evidence + gained, minEvidence);
        streak.windowsHeld += 1;
        streak.misses = 0;
        streak.candidate = candidate;
        streak.bestScore = Math.max(streak.bestScore, candidate.score);
      } else {
        // Returning to a verse this sermon already showed: start one short of
        // the gate, so a single window back in the top candidates is enough.
        // It proved itself earlier in the same sermon and the subject has
        // demonstrably come round again.
        const headStart = this.shown.has(key) ? minEvidence - 1 : 0;
        this.streaks.set(key, {
          candidate,
          evidence: Math.min(headStart + gained, minEvidence),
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

    const surfaced = [...this.streaks.values()]
      .filter(
        (s) => s.evidence >= minEvidence && s.windowsHeld >= minWindowsHeld && s.misses === 0,
      )
      // Most relevant first, among those that have EARNED a place. Duration is
      // the gate; it is not also the ordering.
      //
      // It was the ordering until 2026-12-23, on the reasoning that ordering
      // by score "would make this a similarity search with extra steps". The
      // live test showed the cost of that: a forgiveness sermon whose correct
      // verses sat at ranks 2, 1 and 1 from the very first window surfaced
      // Luke 16:5 instead, and widening topK promoted Genesis 19:9. Because
      // consecutive windows overlap by 62%, a mediocre verse that merely
      // LINGERS accumulates duration, and sorting on duration puts it above a
      // verse the search ranked first. Widening topK recruits more stable
      // mediocrity, so the old order got worse exactly where it should have
      // got better.
      //
      // Sorting by score within the gated set is not a similarity search: the
      // gate has already thrown away everything that could not hold. This asks
      // the remaining question -- of the candidates that stayed, which is
      // closest to what is being said.
      .sort((a, b) => b.bestScore - a.bestScore || b.windowsHeld - a.windowsHeld)
      .slice(0, maxSuggestions);

    for (const streak of surfaced) {
      const key = keyOf(streak.candidate);
      // Re-inserted so a verse shown repeatedly stays recent, rather than
      // ageing out of the memory while it is still on screen.
      this.shown.delete(key);
      this.shown.add(key);
    }
    while (this.shown.size > SHOWN_MEMORY) {
      const oldest = this.shown.values().next().value;
      if (oldest === undefined) break;
      this.shown.delete(oldest);
    }

    return surfaced.map((s) => ({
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

  /** Distinct verses shown so far this sermon. Diagnostics only. */
  get shownCount(): number {
    return this.shown.size;
  }

  /**
   * Evidence held by the most promising verse that has NOT yet earned the
   * screen, so a caller can say "working on it" without naming anything.
   *
   * Deliberately a bare number and not the candidate. The verse leading before
   * the gate is exactly what the gate exists to suppress -- on real sermons it
   * is routinely a census line or a thanksgiving formula -- so naming it would
   * spend the credibility the silence is buying. How CLOSE the engine is can be
   * told honestly; what it is close to cannot, until there is a taxonomy.
   */
  get forming(): number {
    let best = 0;
    for (const streak of this.streaks.values()) {
      if (streak.misses !== 0) continue;
      if (streak.evidence >= this.options.minEvidence) continue;
      best = Math.max(best, streak.evidence);
    }
    return best;
  }

  /** What `forming` is counting towards, so no caller hardcodes the gate. */
  get evidenceNeeded(): number {
    return this.options.minEvidence;
  }
}
