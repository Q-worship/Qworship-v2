import { useCallback, useEffect, useRef } from "react";
import {
  useHFBStore,
  resolveHFBVerse,
  type HFBContextualVerse,
} from "./useHFBStore";
import { keepsRows, waitBeforeShowing } from "../lib/hfbContextualDwell";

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
    const current = useHFBStore.getState().hfbContextualVerses;
    // New scores on the same rows give the operator nothing new to read.
    const sameRows = verses.length === current.length && keepsRows(current, verses);
    if (!sameRows) shownAtRef.current = Date.now();
    useHFBStore.getState().setHfbContextualVerses(verses, theme);
  }, []);

  /**
   * Show the waiting set, or come back when it may be shown.
   *
   * A CLEAR WAITS TOO. It used to be immediate, which took verses away while
   * the operator was still choosing between them.
   */
  const applyPending = useCallback(() => {
    clearDwellTimer();
    const queued = pendingRef.current;
    if (!queued || !isContextualMode()) return;
    const wait = waitBeforeShowing(
      useHFBStore.getState().hfbContextualVerses,
      queued.verses,
      Date.now() - shownAtRef.current,
      // Asked of the page rather than tracked: a panel removed from under the
      // pointer never reports that the pointer left.
      document.querySelector("[data-context-suggestions]:hover") !== null,
    );
    if (wait > 0) {
      dwellTimerRef.current = window.setTimeout(applyPending, wait);
      return;
    }
    pendingRef.current = null;
    show(queued.verses, queued.theme);
  }, [show]);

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
   * nothing, or the operator left the mode, and the panel should clear once
   * the operator has had time to choose. Treating empty as "nothing to do" is
   * how a stale suggestion ends up sitting there for good.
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

    // Only the latest matters: a newer answer, including "nothing", replaces
    // whatever was still waiting.
    pendingRef.current = { verses, theme };
    applyPending();
  }, [applyPending]);

  const dismissSuggestions = useCallback(() => {
    // An explicit dismissal is not subject to the dwell: the operator has
    // looked and decided, which is the whole thing the floor was protecting.
    clearDwellTimer();
    pendingRef.current = null;
    show([]);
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

  return { onSocketOpen, onServerSuggestions, dismissSuggestions, projectSuggestion };
}
