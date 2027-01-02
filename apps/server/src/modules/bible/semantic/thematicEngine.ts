import { searchVersesByMeaning } from "./verseSearch.service.js";
import {
  ThematicTracker,
  type RankedCandidate,
  type ThematicSuggestion,
  type TrackerOptions,
} from "./thematicTracker.js";
import type { ThematicJudge } from "./thematicJudge.js";

/**
 * The contextual suggestion engine: speech in, occasionally a verse out.
 *
 * A SECOND ENGINE beside quote mode, never an extension of it. Quote mode
 * answers "is he READING this verse?" from word overlap; this answers "what is
 * relevant to what he is DISCUSSING?" from meaning. They share a panel and
 * nothing else — different question, different evidence, different failure.
 *
 * Two parts, split so the hard one can be tested without the slow one:
 *   - `verseSearch` says which verses are near this window's meaning.
 *   - `ThematicTracker` decides whether any of them have earned the screen,
 *     which is almost always no. See that file for why silence is the point.
 *
 * WINDOW SIZE IS THE OTHER HALF OF THE DESIGN. Quote mode reads the last 20
 * words, because a quotation is a run of words in order. A theme is not: a
 * preacher takes a minute to establish what he is talking about, and twenty
 * words of it is one sentence that could be about anything. So this reads a
 * much wider window, and advances it by a fixed STRIDE of new words rather
 * than on every utterance — see THEMATIC_STRIDE_WORDS, which is what makes the
 * tracker's streak gate mean anything. That also keeps the cost sane, since
 * every evaluation is an embedding.
 *
 * NOTHING HERE PROJECTS, and nothing here can. It returns suggestions; the
 * operator confirms one, and confirmation goes through the same path a
 * confirmed quote pill takes.
 */

/**
 * Words of speech considered at once.
 *
 * About twenty seconds of preaching. It was 120 -- "roughly a minute" -- on
 * the reasoning that a theme needs that long to be established. The live test
 * on 2026-12-23 showed what the extra length cost, and the mechanism is worth
 * stating because it is counter-intuitive: a LONGER window retrieves WORSE.
 *
 * An embedding of a window is its average meaning. `embedding.service.ts`
 * records Philippians 4:6 scoring 0.44 for the query "worry and anxiety" --
 * three words, all of them about the subject. Spread the same signal across
 * 120 words of birds, flowers, money and a diagnosis and the subject is a
 * fraction of the vector, while the devotional register that runs through
 * every sentence is most of it. Measured: the same anxiety sermon put
 * Philippians 4:6 at rank 35 on a 120-word window and rank 2 on a 45-word one.
 *
 * It also halves time-to-first-suggestion -- 48 words against 96 on a real
 * forgiveness sermon, with the same correct verse -- and latency is what the
 * first operator to use this complained about.
 *
 * The cost is real and was measured before this was changed: ~50% more
 * suggestions (19.59 per 1,000 words against 13.01) and 1.75x the embeddings
 * per word, which lands on the hours model. `pnpm measure:thematic --window N
 * --stride N --held N` is how to re-cost a different choice.
 */
export const THEMATIC_WINDOW_WORDS = 45;

/**
 * New words required before the window is scored again.
 *
 * THIS IS WHAT MAKES `minWindowsHeld` MEAN ANYTHING, and it was missing. The
 * engine first advanced its window once per utterance, and the corpus replay
 * on 2026-12-23 showed what that cost: segments average ~11.5 words, so
 * consecutive 120-word windows shared ~90% of their text, "three consecutive
 * windows" was ~35 words of new speech on 85 carried over, and 75.2% of all
 * suggestions surfaced at exactly the three-window minimum. A streak gate over
 * a window that barely moves measures the window's own autocorrelation, not
 * whether the preacher stayed on a subject.
 *
 * At 20 against a 45-word window, consecutive windows overlap by 56% —
 * deliberately, so a theme survives one digression, which is the same reason
 * `forgetAfterMisses` is 1 — and two windows is ~40 words of fresh speech,
 * which is what the gate now asks for. See THEMATIC_WINDOW_WORDS for why both
 * numbers came down together, and `minWindowsHeld` for why the gate is two.
 *
 * Every evaluation is an embedding plus a scan of 31,103 vectors, so the
 * stride is also the cost dial: one evaluation per 34 words of speech, and
 * cost lands on the hours model.
 */
export const THEMATIC_STRIDE_WORDS = 20;

/**
 * Above this nearest-verse similarity, the window is IGNORED entirely.
 *
 * A CEILING, which is the opposite of what this engine was built with and is
 * the single most important thing measured about it. The register problem --
 * thanksgiving and praise formulae topping every corpus run, corroborated by
 * what the preacher actually cited 0% of the time -- was never a retrieval
 * failure. When somebody says "we thank you Lord, we praise your holy name",
 * the genuinely nearest verse IS 1 Thessalonians 1:2, and the engine was
 * right. Being semantically nearest to what was just said is simply not the
 * same as being worth suggesting.
 *
 * Measured over four scripts, the separation is clean and there is no overlap:
 *
 *     worship / prayer register   top1 0.702 - 0.765   (all 6 windows)
 *     forgiveness teaching        top1 0.401 - 0.615
 *     anxiety teaching            top1 0.365 - 0.598
 *
 * So the bands mean something real:
 *
 *   - VERY HIGH similarity: the speaker is more or less saying the verse --
 *     reading it, praying it, or reciting the same devotional phrases. A
 *     suggestion here is a mirror, not a contribution. Verbatim reading is
 *     quote mode's question and it answers it far better, from word overlap.
 *   - MODERATE: the speaker is DISCUSSING something the verse is about. This
 *     is the only band this engine has any business in.
 *   - LOW: nothing to say.
 *
 * Note what this does NOT do: it never silences a verse for scoring well. It
 * silences a WINDOW, because "is the speaker reciting or teaching" is a
 * property of the speech, not of any candidate. Filtering individual
 * candidates above the ceiling would be worse than useless -- it would drop
 * the thanksgiving verses and promote whatever random verse sat below them.
 *
 * 0.66 sits between the two measured ranges. It is deliberately nearer the
 * generic end, because wrongly silencing a real subject costs a suggestion
 * while wrongly admitting prayer costs the panel's credibility.
 */
export const THEMATIC_MAX_WINDOW_SCORE = 0.66;

/** Candidates fetched per window, before the tracker filters them. */
const SEARCH_LIMIT = 10;

/**
 * Candidates offered to the AI judge, and the speech it reads.
 *
 * Both wider than the tracker's. Retrieval often has the right verse in the
 * twenties rather than the top eight, and a model, unlike an embedding, does
 * not average a longer passage into generic devotional meaning.
 */
const JUDGE_CANDIDATES = 30;
const JUDGE_SPEECH_WORDS = 150;

/**
 * How sure the AI must be to speak before the tracker is satisfied.
 *
 * The tracker waits for several verses of ONE CHAPTER to agree, which a subject
 * told all over the Bible never gives it. On 2026-12-30 an operator spoke 63
 * words on the crucifixion and saw nothing, with 1 Corinthians 2:2 ranked first
 * from word 26. Asked at that point, the AI named the theme and three verses.
 */
export const THEMATIC_EARLY_CONFIDENCE = 85;
/** While verses are showing, ask early only every other window: they stay up 15s anyway. */
const EARLY_WINDOWS_APART = 2;
/**
 * Unanswered questions in a row before the engine carries on without the AI.
 *
 * One is a blip, and no reason to swap judged verses for unjudged ones. A run
 * of them is an outage or a spent quota, and keeping the old verses through
 * that froze the panel on a subject the preacher had left.
 */
const AI_SILENT_AFTER = 2;

/** A suggestion as the panel shows it. */
export interface JudgedSuggestion extends ThematicSuggestion {
  /** 0-100 from the AI judge; null when it did not answer. Never the similarity score. */
  confidence: number | null;
}

export interface ThematicEngineOptions extends TrackerOptions {
  windowWords?: number;
  strideWords?: number;
  maxWindowScore?: number;
  /**
   * Chooses and scores the verses once the tracker says there is something to
   * say. OPT-IN: without it the engine sends speech nowhere, which is what
   * lets the corpus replays run over real churches' sermons.
   */
  judge?: ThematicJudge;
  /**
   * Ask the judge before the tracker is satisfied, and show only verses it
   * scores at least this highly. Off unless set; the live socket sets it.
   */
  earlyConfidence?: number;
  /** Injectable so a replay can score 587 sermons without a live search. */
  search?: (query: string, limit: number) => Promise<RankedCandidate[]>;
}

const defaultSearch = async (query: string, limit: number): Promise<RankedCandidate[]> => {
  const hits = await searchVersesByMeaning(query, { limit, minScore: 0 });
  return hits.map((h) => ({
    book: h.book,
    chapter: h.chapter,
    verse: h.verse,
    text: h.text,
    score: h.score,
  }));
};

const refOf = (c: RankedCandidate) => `${c.book} ${c.chapter}:${c.verse}`;

export class ThematicEngine {
  private readonly tracker: ThematicTracker;
  private readonly windowWords: number;
  private readonly strideWords: number;
  private readonly maxWindowScore: number;
  private readonly search: (query: string, limit: number) => Promise<RankedCandidate[]>;
  private readonly judge?: ThematicJudge;
  private readonly earlyConfidence?: number;
  private words: string[] = [];
  /** A longer tail of the same speech, for the judge only. */
  private speech: string[] = [];
  /** New words heard since the window was last scored. */
  private sinceEval = 0;
  /**
   * What the last evaluation put on screen.
   *
   * Returned unchanged between evaluations, because the caller is asking
   * "what should be on screen NOW" and the answer between strides is "the same
   * as a moment ago". Returning [] would blink the panel off and on every few
   * seconds, which reads as a fault.
   */
  private current: JudgedSuggestion[] = [];
  private currentTheme = "";
  /** The tracker's set the judge last answered for, so it is asked once per change. */
  private judgedKey = "";
  private judgementCount = 0;
  /** Questions in a row the judge has not answered. Any answer clears it. */
  private unanswered = 0;
  private evaluationCount = 0;
  /** Numbers each window. Never reset, so an answer from before a reset is recognisable. */
  private lastWindow = 0;
  /** The newest window whose answer is on screen; anything older is too late. */
  private settledWindow = 0;
  /** The last window the judge was asked about early. */
  private earlyWindow = 0;
  private skippedCount = 0;
  private lastWindowSkipped = false;

  constructor({ windowWords, strideWords, maxWindowScore, search, judge, earlyConfidence, ...trackerOptions }: ThematicEngineOptions = {}) {
    this.tracker = new ThematicTracker(trackerOptions);
    this.windowWords = windowWords ?? THEMATIC_WINDOW_WORDS;
    this.strideWords = Math.max(1, strideWords ?? THEMATIC_STRIDE_WORDS);
    this.maxWindowScore = maxWindowScore ?? THEMATIC_MAX_WINDOW_SCORE;
    this.search = search ?? defaultSearch;
    this.judge = judge;
    this.earlyConfidence = earlyConfidence;
  }

  /** A new sermon, or the operator cleared the panel. */
  reset(): void {
    this.tracker.reset();
    this.words = [];
    this.speech = [];
    this.sinceEval = 0;
    this.current = [];
    this.currentTheme = "";
    this.judgedKey = "";
    this.judgementCount = 0;
    this.unanswered = 0;
    this.evaluationCount = 0;
    this.settledWindow = this.lastWindow + 1;
    this.skippedCount = 0;
    this.lastWindowSkipped = false;
  }

  /**
   * Take one finalised utterance; return what should be on screen now.
   *
   * Usually an empty array. A caller should treat that as the normal answer
   * and show nothing, not as a failure to find something.
   */
  async observeUtterance(text: string, now: number = Date.now()): Promise<JudgedSuggestion[]> {
    const incoming = (text ?? "").trim().split(/\s+/).filter(Boolean);
    if (incoming.length === 0) return [];

    this.words = [...this.words, ...incoming].slice(-this.windowWords);
    if (this.judge) this.speech = [...this.speech, ...incoming].slice(-JUDGE_SPEECH_WORDS);
    this.sinceEval += incoming.length;
    // Below about a third of a window there is not yet enough context for
    // "what is this about" to mean anything, and an early wrong answer is how
    // an operator learns to stop looking.
    if (this.words.length < this.windowWords / 3) return [];
    // Not enough NEW speech to be a different question. See
    // THEMATIC_STRIDE_WORDS -- scoring here anyway is what made the streak
    // gate meaningless.
    // The first window has no predecessor to differ from, so when the judge may
    // speak early it need not wait for a full stride.
    const first = this.evaluationCount === 0 && this.earlyConfidence !== undefined;
    if (!first && this.sinceEval < this.strideWords) return this.current;

    this.sinceEval = 0;
    this.evaluationCount += 1;
    const window = ++this.lastWindow;
    const ranked = await this.search(
      this.words.join(" "),
      this.judge ? JUDGE_CANDIDATES : SEARCH_LIMIT,
    );

    // Overtaken while searching, by a newer window or a reset.
    if (window < this.settledWindow) return this.current;

    // Too close: the speaker is reciting rather than teaching. The window is
    // SKIPPED, not observed -- the tracker never sees it, so no streak
    // accumulates and, just as deliberately, none decays. A preacher who
    // breaks into prayer in the middle of a point has not changed the subject,
    // and should not lose the evidence built before it.
    if (ranked.length > 0 && ranked[0].score > this.maxWindowScore) {
      this.skippedCount += 1;
      this.lastWindowSkipped = true;
      return this.current;
    }
    this.lastWindowSkipped = false;

    // The tracker sees the same shortlist with or without a judge, so its
    // measured behaviour does not change when one is attached.
    const gated = this.tracker.observe(ranked.slice(0, SEARCH_LIMIT), now);
    return this.settle(gated, ranked, window);
  }

  /** Decide what the panel shows, given what the tracker let through. */
  private async settle(
    gated: ThematicSuggestion[],
    ranked: RankedCandidate[],
    window: number,
  ): Promise<JudgedSuggestion[]> {
    const key = gated.map(refOf).join("|");
    const unscored = () => gated.map((s) => ({ ...s, confidence: null }));

    if (gated.length === 0 && this.judge && this.earlyConfidence !== undefined) {
      return this.settleEarly(ranked, this.judge, this.earlyConfidence, window);
    }
    if (gated.length === 0 || !this.judge) {
      this.settledWindow = window;
      this.judgedKey = "";
      this.currentTheme = "";
      this.current = unscored();
      return this.current;
    }
    // Same set as last time: the answer stands, and asking again would pay for
    // confidences that wobble a point or two on screen.
    if (key === this.judgedKey) {
      this.settledWindow = window;
      return this.current;
    }

    const inRanked = new Set(ranked.map(refOf));
    const pool = [...ranked, ...gated.filter((s) => !inRanked.has(refOf(s)))];
    this.judgementCount += 1;
    const verdict = await this.judge(this.speech.join(" "), pool);
    this.unanswered = verdict ? 0 : this.unanswered + 1;
    // Too late only if a newer window has ANSWERED. One that was merely scored
    // may turn out to be prayer and answer nothing, and dropping this for it
    // would lose a good suggestion with nothing in its place.
    if (window < this.settledWindow) return this.current;
    this.settledWindow = window;

    // With early judging the AI is asked often enough to be rate limited, so a
    // single refusal keeps the judged verses. See AI_SILENT_AFTER.
    if (
      !verdict &&
      this.earlyConfidence !== undefined &&
      this.current.length > 0 &&
      this.unanswered < AI_SILENT_AFTER
    ) {
      return this.current;
    }
    if (!verdict) {
      // Left unjudged, so the next window asks again.
      this.judgedKey = "";
      this.currentTheme = "";
      this.current = unscored();
      return this.current;
    }
    this.judgedKey = key;
    this.currentTheme = verdict.theme;
    // A verse the judge raised from further down has no streak of its own, so
    // it carries the subject's: it is on screen because that subject held.
    const heldMs = Math.max(...gated.map((s) => s.heldMs));
    const windowsHeld = Math.max(...gated.map((s) => s.windowsHeld));
    this.current = verdict.verses.map(({ candidate, confidence }) => ({
      ...candidate,
      heldMs,
      windowsHeld,
      confidence,
    }));
    return this.current;
  }

  /** The tracker is not sure yet: let the judge speak, but only when it is. */
  private async settleEarly(
    ranked: RankedCandidate[],
    judge: ThematicJudge,
    atLeast: number,
    window: number,
  ): Promise<JudgedSuggestion[]> {
    if (this.current.length > 0 && window - this.earlyWindow < EARLY_WINDOWS_APART) {
      return this.current;
    }
    this.earlyWindow = window;
    this.judgementCount += 1;
    const verdict = await judge(this.speech.join(" "), ranked);
    this.unanswered = verdict ? 0 : this.unanswered + 1;
    if (window < this.settledWindow) return this.current;
    // One missed answer says nothing about the verses on screen, so they stay.
    if (!verdict && this.unanswered < AI_SILENT_AFTER) return this.current;
    this.settledWindow = window;
    this.judgedKey = "";
    if (!verdict) {
      // Nobody is left to vouch for them, and the tracker has nothing either.
      this.currentTheme = "";
      this.current = [];
      return this.current;
    }
    this.currentTheme = verdict.theme;
    this.current = verdict.verses
      .filter((v) => v.confidence >= atLeast)
      .map(({ candidate, confidence }) => ({ ...candidate, heldMs: 0, windowsHeld: 1, confidence }));
    return this.current;
  }

  /** The judge's name for what is on screen, or "" when nothing is or it did not answer. */
  get theme(): string {
    return this.current.length > 0 ? this.currentTheme : "";
  }

  /** Times the AI was asked. Diagnostics and cost only. */
  get judgements(): number {
    return this.judgementCount;
  }

  /** How many verses are currently building evidence. Diagnostics only. */
  get tracked(): number {
    return this.tracker.tracked;
  }

  /**
   * How many times the window has actually been SCORED. Diagnostics only.
   *
   * Not the same as utterances observed, and that distinction is the whole
   * point of the stride: a caller measuring cost or window count wants this
   * number, not how many times it called `observeUtterance`.
   */
  get evaluations(): number {
    return this.evaluationCount;
  }

  /** Windows ignored for being too close to the speech. Diagnostics only. */
  get skipped(): number {
    return this.skippedCount;
  }

  /**
   * What the panel can honestly say between silence and a suggestion.
   *
   * `forming` is how much evidence the most promising unqualified verse holds,
   * `needed` the gate, and `reciting` whether the LAST window was skipped for
   * being too close to the speech. Together they let an operator tell "working
   * on it" and "deliberately quiet, this is prayer" apart from "apparently
   * dead", which the panel could not distinguish at all.
   */
  get progress(): { forming: number; needed: number; reciting: boolean } {
    return {
      forming: this.tracker.forming,
      needed: this.tracker.evidenceNeeded,
      reciting: this.lastWindowSkipped,
    };
  }
}
