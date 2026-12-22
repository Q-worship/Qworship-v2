import { useState } from "react";
import { Loader2, Search } from "lucide-react";
import { apiClient } from "@/lib/api";
import { useHFBStore } from "../../hooks/useHFBStore";
import { parseHFBReference } from "../../lib/hfbFastReferenceParser";
import { BIBLE_BOOKS_LCC } from "../../data/bibleBooks";

interface Props {
  /** Project a verse of the chapter now loaded in the HFB store. */
  onProject: (verseNumber: number, text: string) => void;
}

/**
 * Book names, split two ways for the test below.
 *
 * Single-word names are matched as WHOLE WORDS and multi-word names as a
 * phrase. Splitting the multi-word ones into their parts would put "of" in
 * this set -- from "Song of Solomon" -- and "love of god" would then read as a
 * reference, which is the exact failure this is here to prevent.
 */
const SINGLE_WORD_BOOKS = new Set(
  BIBLE_BOOKS_LCC.map((b) => b.name.toLowerCase()).filter((name) => !name.includes(" ")),
);
const MULTI_WORD_BOOKS = BIBLE_BOOKS_LCC.map((b) => b.name.toLowerCase()).filter((name) =>
  name.includes(" "),
);

/**
 * Could this plausibly be a scripture reference at all?
 *
 * This guard exists because of a real failure, not a theoretical one. Typing
 * "love of god" reached /bible/search, which is tuned for SPOKEN commands and
 * answers with its best guess -- it returned Proverbs 1:4 and the Live Console
 * projected it. An unrelated verse on the screen is far worse than no answer,
 * and it also meant the topical tier was unreachable for exactly the phrases
 * it exists to serve: a topic almost never contains a book name or a digit.
 *
 * The endpoint is not at fault and is not changed: it is lenient on purpose,
 * because a preacher saying a reference aloud arrives mangled and a best guess
 * is the right behaviour there. It is the wrong behaviour for typed text,
 * where the operator can see what they wrote, so the judgement belongs here.
 *
 * Deliberately generous: any digit, or a book name, is enough. "Psalms" alone
 * passes, "1 cor 13" passes, "John" passes. A false pass costs a round trip
 * and falls through to topical anyway; a false FAIL would make a real
 * reference unreachable, which is the one outcome worth avoiding.
 */
export function looksLikeReference(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\d/.test(lower)) return true;
  if (MULTI_WORD_BOOKS.some((name) => lower.includes(name))) return true;
  return lower
    .split(/[^a-z]+/)
    .filter(Boolean)
    .some((word) => SINGLE_WORD_BOOKS.has(word));
}

interface TopicalHit {
  book: string;
  chapter: number;
  verse: number;
  reference: string;
  /** KJV text, shown so the operator can choose. Not what gets projected. */
  text: string;
}

/**
 * Typed search for the Hands-Free Bible stage, so the operator can reach a
 * passage without saying it. Three tiers, tried in order, so the operator
 * never has to say which KIND of thing they are typing:
 *
 *  1. A full reference ("John 3:16") parses locally and loads instantly.
 *  2. Anything that STILL LOOKS LIKE ONE ("Jn 3:16", "1 cor 13") goes through
 *     the same /bible/search the On-screen Bible uses. "Looks like one" is
 *     tested here rather than left to that endpoint -- see `looksLikeReference`
 *     for why it has to be.
 *  3. Anything else -- "forgiveness", "worry and anxiety", "God provides" --
 *     goes to /bible/topical, which finds verses by MEANING. The KJV says "Be
 *     careful for nothing" where a person says anxiety, so this tier reaches
 *     verses no amount of word matching can.
 *
 * The first two project immediately, because a reference has one answer. The
 * third cannot: a topic has many, so it lists them and the operator picks. The
 * projection itself is the same `onProject` in every case.
 *
 * Matching for tier 3 is done against the KJV (the only translation embedded),
 * but the listed verse is loaded in the version this church is working in
 * before it reaches the screen, so a church on NIV projects NIV.
 */
export function HFBReferenceSearch({ onProject }: Props) {
  const [query, setQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topical, setTopical] = useState<TopicalHit[]>([]);

  const resolve = async (text: string, version: string) => {
    const local = parseHFBReference(text);
    if (local) return { book: local.book, chapter: local.chapter, verse: local.verse };
    // Only ask the reference endpoint about things that could be references.
    if (!looksLikeReference(text)) return null;
    const { data } = await apiClient.get(
      `/bible/search?reference=${encodeURIComponent(text)}&version=${version.toLowerCase()}`,
    );
    const passage = data?.success ? data.passage : null;
    if (!passage?.book || !passage.verses?.length) return null;
    return { book: String(passage.book).trim(), chapter: Number(passage.chapter), verse: Number(passage.verses[0].number) };
  };

  /** Load a reference in the church's own version and put it on screen. */
  const projectReference = async (book: string, chapter: number, verse: number) => {
    const { hfbVersion, fetchHFBChapter } = useHFBStore.getState();
    await fetchHFBChapter(book, chapter, hfbVersion, verse);
    const loaded = useHFBStore.getState().hfbChapterVerses.find((v) => Number(v.number) === verse);
    if (!loaded) {
      setError(`${book} ${chapter}:${verse} isn't available in ${hfbVersion}.`);
      return;
    }
    onProject(verse, loaded.text);
  };

  const search = async () => {
    const text = query.trim();
    if (!text) {
      setError("Enter a reference or a topic");
      return;
    }
    setIsSearching(true);
    setError(null);
    setTopical([]);
    try {
      const { hfbVersion } = useHFBStore.getState();
      const ref = await resolve(text, hfbVersion);
      if (ref) {
        await projectReference(ref.book, ref.chapter, ref.verse);
        return;
      }

      // Not a reference, so read it as a topic. This is the only tier that
      // does not project: the operator chooses from what comes back.
      const { data } = await apiClient.get(
        `/bible/topical?q=${encodeURIComponent(text)}&limit=8`,
      );
      const results: TopicalHit[] = data?.success ? data.results ?? [] : [];
      if (results.length === 0) {
        setError("No scripture found for that.");
        return;
      }
      setTopical(results);
    } catch {
      setError("Error searching the Bible. Please try again.");
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="mb-2">
      <div className="flex overflow-hidden rounded-lg border border-[#2d2d4a] focus-within:border-cyan-700">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-500" />
          <input
            type="text"
            placeholder="Reference or topic: John 3:16, forgiveness"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (error) setError(null);
              if (topical.length) setTopical([]);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") search();
            }}
            className="w-full bg-[#0d0d1a] py-2 pl-8 pr-2 text-xs text-white placeholder-gray-600 focus:outline-none"
          />
        </div>
        <button
          onClick={search}
          disabled={isSearching}
          title="Search and project"
          className="flex w-10 shrink-0 items-center justify-center bg-cyan-700 text-white transition-colors hover:bg-cyan-600 disabled:opacity-50"
        >
          {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
        </button>
      </div>
      {error && <p className="mt-1 text-[10px] text-red-400">{error}</p>}

      {/*
        Topical results. Listed rather than projected, and labelled as
        RELATED so nothing here reads as "the preacher is reading this" --
        that claim belongs to the quote pill alone. Clicking projects through
        the same path as a reference.
      */}
      {topical.length > 0 && (
        <div className="mt-1.5 rounded-lg border border-[#2d2d4a] bg-[#0d0d1a]">
          <div className="flex items-center justify-between px-2.5 py-1 border-b border-[#2d2d4a]">
            <span className="text-[9px] font-bold uppercase tracking-widest text-gray-600">
              Related to "{query.trim()}"
            </span>
            <button
              onClick={() => setTopical([])}
              className="text-[9px] text-gray-700 transition-colors hover:text-gray-400"
            >
              Close
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto bible-nav-scroll">
            {topical.map((hit) => (
              <button
                key={hit.reference}
                onClick={() => {
                  setTopical([]);
                  void projectReference(hit.book, hit.chapter, hit.verse);
                }}
                className="block w-full border-b border-[#1d1d33] px-2.5 py-1.5 text-left transition-colors last:border-b-0 hover:bg-cyan-900/20"
              >
                <span className="text-[10px] font-semibold text-cyan-300">{hit.reference}</span>
                <span className="mt-0.5 block text-[10px] leading-snug text-gray-400">
                  {hit.text.length > 120 ? `${hit.text.slice(0, 120)}...` : hit.text}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
