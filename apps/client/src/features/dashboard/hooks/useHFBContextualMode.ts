import { useCallback, useEffect, useRef } from "react";
import {
  useHFBStore,
  resolveHFBVerse,
  type HFBContextualVerse,
  type HFBContextualProgress,
} from "./useHFBStore";

/**
 * useHFBContextualMode — CONTEXTUAL MODE
 *
 * The client half of the thematic engine. Thinner than useHFBQuoteMode on
 * purpose: quote mode arbitrates between a local read-along matcher and the
 * server, because reading along with a loaded chapter can be done in the
 * browser. Thematic matching cannot — it needs 31,103 embedded verses — so
 * there is exactly one tier and this hook only receives, stores and projects.
 *
 * It never projects on its own. `projectVerse` is handed in by
 * useHandsfreeBible so confirmation goes through the exact same path as a
 * server bible_match, which is the same guarantee quote mode gives.
 *
 * To remove the feature: delete this file, HFBContextualSuggestions.tsx, the
 * store fields, and the call sites marked "CONTEXTUAL MODE".
 */

/**
 * How long a suggestion stays on screen before it may be replaced or cleared.
 *
 * A FLOOR, not an expiry, and the asymmetry is the point.
 *
 * Quote mode has the opposite shape -- `PILL_TTL_MS` of 45s, after which a
 * verbatim suggestion disappears -- because a quotation is a moment: it
 * happened, and then it is over. A theme is a stretch, and the engine already
 * knows when the preacher leaves it, because the evidence for that verse
 * lapses. So there is no maximum here: imposing one would hide a verse while
 * he is still on the subject, which is the single thing a "related" panel must
 * not do.
 *
 * The floor exists because the engine can change its mind faster than a person
 * can read. Replaying real sermons, the panel changed nine times across 400
 * words -- some suggestions lasting a single stride, under ten seconds. And
 * this panel is slower to read than the verbatim pill by its nature: three
 * rows of reference and text, judged on "is this relevant to what he is
 * saying", which is interpretation done under time pressure, where a verbatim
 * match can be checked in two seconds against the words being spoken. A
 * suggestion that vanishes before it can be read was never offered.
 *
 * 8 seconds is enough to read a leading reference and its first line. It was 20,
 * borrowed from when quote mode's pill dims, and that made this the longest
 * single wait in the feature: a new theme could be known and held back.
 */
export const MIN_DWELL_MS = 8_000;

interface UseHFBContextualModeParams {
  projectVerse: (book: string, chapter: number, verse: number, text: string) => void;
}

export function useHFBContextualMode({ projectVerse }: UseHFBContextualModeParams) {
  const lastSeqRef = useRef(0);
  /** When the set currently on screen was put there, for the dwell floor. */
  const shownAtRef = useRef(0);
  /** A change held back by the dwell. Only the latest is kept. */
  const pendingRef = useRef<{ verses: HFBContextualVerse[]; theme: string } | null>(null);
  const dwellTimerRef = useRef<number | null>(null);

  // Runs beside quote mode, never instead of it.
  const isContextualMode = () => {
    const { hfbSubMode, hfbContextEnabled } = useHFBStore.getState();
    return hfbSubMode === "quote" && hfbContextEnabled;
  };

  const clearDwellTimer = () => {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  };

  /** Put a set on screen now, and start its dwell. */
  const show = useCallback((verses: HFBContextualVerse[], theme = "") => {
    shownAtRef.current = Date.now();
    useHFBStore.getState().setHfbContextualVerses(verses, theme);
  }, []);

  // A timer outliving the console would fire into a dead store, and one
  // outliving a switch-off would bring back a set from before it.
  const active = useHFBStore((s) => s.hfbSubMode === "quote" && s.hfbContextEnabled);
  useEffect(() => {
    return () => {
      clearDwellTimer();
      pendingRef.current = null;
    };
  }, [active]);

  /** A new socket counts from one again; keeping the old count would drop its first messages. */
  const onSocketOpen = useCallback(() => {
    lastSeqRef.current = 0;
  }, []);

  /**
   * Take one set of ranked candidates from the server.
   *
   * An EMPTY list is meaningful and must be stored: it means the engine has
   * nothing, or the operator left the mode, and the panel should clear rather
   * than keep showing a theme the preacher has moved on from. Treating empty
   * as "nothing to do" is how a stale suggestion ends up sitting there.
   */
  const onServerSuggestions = useCallback((data: {
    seq: number;
    theme?: string;
    suggestions: Array<{
      book: string;
      chapter: number;
      verse: number;
      text: string;
      windowsHeld: number;
      heldMs: number;
      confidence?: number | null;
    }>;
  }) => {
    if (!isContextualMode()) return;
    // Sequence numbers guard against out-of-order delivery, the same way the
    // quote pill's do. An older set must never overwrite a newer one.
    if (data.seq <= lastSeqRef.current) return;
    lastSeqRef.current = data.seq;

    const verses: HFBContextualVerse[] = (data.suggestions ?? []).map((s) => ({
      book: s.book,
      chapter: s.chapter,
      verse: s.verse,
      reference: `${s.book} ${s.chapter}:${s.verse}`,
      text: s.text,
      windowsHeld: s.windowsHeld,
      heldMs: s.heldMs,
      confidence: s.confidence ?? null,
    }));
    const theme = data.theme ?? "";

    const current = useHFBStore.getState().hfbContextualVerses;
    const elapsed = Date.now() - shownAtRef.current;

    // A CLEAR IS NEVER HELD BACK. An empty set means the engine has lost the
    // subject -- the preacher has moved on -- and the dwell exists to stop a
    // good suggestion vanishing before it can be read, not to keep a stale one
    // on screen after it stopped being true. Holding this back showed verses
    // about the PREVIOUS subject for seconds into the next one,
    // which is the opposite of what the floor is for.
    if (verses.length === 0) {
      clearDwellTimer();
      pendingRef.current = null;
      show([]);
      return;
    }
    // Nothing on screen has a dwell to serve, and a change that KEEPS the
    // leading suggestion takes nothing away from the operator -- a fourth
    // verse corroborating the same passage, or a re-rank below the top row --
    // so only a replacement waits.
    const keepsLead =
      current.length > 0 && verses.some((v) => v.reference === current[0].reference);

    if (current.length > 0 && !keepsLead && elapsed < MIN_DWELL_MS) {
      pendingRef.current = { verses, theme };
      clearDwellTimer();
      dwellTimerRef.current = window.setTimeout(() => {
        dwellTimerRef.current = null;
        const queued = pendingRef.current;
        pendingRef.current = null;
        // The operator may have dismissed or left the mode while this waited.
        if (queued && isContextualMode()) show(queued.verses, queued.theme);
      }, MIN_DWELL_MS - elapsed);
      return;
    }

    clearDwellTimer();
    pendingRef.current = null;
    show(verses, theme);
  }, [show]);

  /**
   * Take an activity tick.
   *
   * Not subject to the dwell and never touching the suggestions: this says
   * whether anything is happening, not what to show. Dropped when the panel
   * already has rows, because the rows are the better answer.
   */
  const onServerProgress = useCallback((data: HFBContextualProgress) => {
    if (!isContextualMode()) return;
    useHFBStore.getState().setHfbContextualProgress({
      forming: Number(data.forming) || 0,
      needed: Number(data.needed) || 0,
      reciting: !!data.reciting,
    });
  }, []);

  const dismissSuggestions = useCallback(() => {
    // An explicit dismissal is not subject to the dwell: the operator has
    // looked and decided, which is the whole thing the floor was protecting.
    clearDwellTimer();
    pendingRef.current = null;
    show([]);
    // A dismissal also drops the activity line: the operator has looked and
    // decided, and "working on it" immediately afterwards reads as nagging.
    useHFBStore.getState().setHfbContextualProgress({ forming: 0, needed: 0, reciting: false });
  }, [show]);

  /**
   * Project one of the three.
   *
   * The engine only knows KJV, because that is the only translation the verse
   * index is built from. The operator may be projecting in something else, so
   * the reference is re-resolved in the ACTIVE version and the KJV text is
   * used only when it is the active one. Projecting KJV words under an NIV
   * heading would be a quiet lie to the congregation.
   */
  const projectSuggestion = useCallback(async (verse: HFBContextualVerse) => {
    const version = useHFBStore.getState().hfbVersion;
    const resolved = await resolveHFBVerse(verse.book, verse.chapter, verse.verse, version);
    const text = resolved?.text ?? (version.toLowerCase() === "kjv" ? verse.text : "");
    if (!text) {
      console.warn(`[HFB Contextual] Could not resolve ${verse.reference} in ${version}`);
      return;
    }
    dismissSuggestions();
    projectVerse(verse.book, verse.chapter, verse.verse, text);
  }, [projectVerse, dismissSuggestions]);

  return { onSocketOpen, onServerSuggestions, onServerProgress, dismissSuggestions, projectSuggestion };
}
