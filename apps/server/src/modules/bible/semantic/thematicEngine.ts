import { searchVersesByMeaning } from "./verseSearch.service.js";
import {
  ThematicTracker,
  type RankedCandidate,
  type ThematicSuggestion,
  type TrackerOptions,
} from "./thematicTracker.js";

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
 * much wider window and advances it per utterance rather than per partial —
 * which also keeps the cost sane, since every window is an embedding.
 *
 * NOTHING HERE PROJECTS, and nothing here can. It returns suggestions; the
 * operator confirms one, and confirmation goes through the same path a
 * confirmed quote pill takes.
 */

/**
 * Words of speech considered at once.
 *
 * Roughly a minute of preaching. Wide enough that a theme has been
 * established rather than glanced at, narrow enough that the window still
 * moves with the sermon instead of averaging the whole of it.
 */
export const THEMATIC_WINDOW_WORDS = 120;

/** Candidates fetched per window, before the tracker filters them. */
const SEARCH_LIMIT = 10;

export interface ThematicEngineOptions extends TrackerOptions {
  windowWords?: number;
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

export class ThematicEngine {
  private readonly tracker: ThematicTracker;
  private readonly windowWords: number;
  private readonly search: (query: string, limit: number) => Promise<RankedCandidate[]>;
  private words: string[] = [];

  constructor({ windowWords, search, ...trackerOptions }: ThematicEngineOptions = {}) {
    this.tracker = new ThematicTracker(trackerOptions);
    this.windowWords = windowWords ?? THEMATIC_WINDOW_WORDS;
    this.search = search ?? defaultSearch;
  }

  /** A new sermon, or the operator cleared the panel. */
  reset(): void {
    this.tracker.reset();
    this.words = [];
  }

  /**
   * Take one finalised utterance; return what should be on screen now.
   *
   * Usually an empty array. A caller should treat that as the normal answer
   * and show nothing, not as a failure to find something.
   */
  async observeUtterance(text: string, now: number = Date.now()): Promise<ThematicSuggestion[]> {
    const incoming = (text ?? "").trim().split(/\s+/).filter(Boolean);
    if (incoming.length === 0) return [];

    this.words = [...this.words, ...incoming].slice(-this.windowWords);
    // Below about a third of a window there is not yet enough context for
    // "what is this about" to mean anything, and an early wrong answer is how
    // an operator learns to stop looking.
    if (this.words.length < this.windowWords / 3) return [];

    const ranked = await this.search(this.words.join(" "), SEARCH_LIMIT);
    return this.tracker.observe(ranked, now);
  }

  /** How many verses are currently building evidence. Diagnostics only. */
  get tracked(): number {
    return this.tracker.tracked;
  }
}
