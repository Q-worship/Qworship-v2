import type { HFBContextualVerse, HFBSuggestedVerse } from "../hooks/useHFBStore";

/**
 * Drop the verse the quote pill is already showing.
 *
 * Both engines hear the same speech, so a verse being read aloud is often also
 * the nearest in meaning. "He is reading this" is the stronger claim, so the
 * quote pill keeps it and the context list does not repeat it.
 *
 * Applied when drawing rather than when receiving: once the quote pill goes,
 * a verse that is still on the subject may take its place in the list again.
 */
export function withoutQuoted(
  verses: HFBContextualVerse[],
  quoted: Pick<HFBSuggestedVerse, "book" | "chapter" | "verse" | "verseEnd"> | null,
): HFBContextualVerse[] {
  if (!quoted) return verses;
  const last = Math.max(quoted.verse, quoted.verseEnd ?? quoted.verse);
  return verses.filter(
    (v) =>
      v.book !== quoted.book ||
      v.chapter !== quoted.chapter ||
      v.verse < quoted.verse ||
      v.verse > last,
  );
}
