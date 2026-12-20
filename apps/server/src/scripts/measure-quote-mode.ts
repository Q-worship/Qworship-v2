import dotenv from "dotenv";
import fs from "fs";
import { connectDB } from "../core/db.js";
import { SermonTranscript } from "../modules/sermons/sermon.model.js";
import { kjvQuoteIndex } from "../modules/bible/handsfreeBible/kjvQuoteIndex.js";
import {
  replaySermon,
  verifySuggestion,
  corroboratedByCitation,
  type Suggestion,
} from "../modules/bible/handsfreeBible/quoteReplay.js";

dotenv.config();

/**
 * READ ONLY. What quote mode would have suggested across every stored sermon.
 *
 * Quote mode shipped before anything stored a transcript, so its real
 * behaviour has never been looked at: not its precision, not how often it
 * speaks, not whether a handful of famous verses account for most of it. The
 * corpus exists now. This replays it.
 *
 * By default it prints NUMBERS ONLY — no line of anybody's sermon — so it can
 * be run against production. `--sample N --out <file>` writes a judging file
 * containing real transcript text, for the one thing this cannot compute:
 * whether a suggestion was actually right. Keep that file out of the repo.
 *
 * READ THE NUMBERS IN THIS ORDER:
 *
 *  1. UNVERIFIED. The matcher's own claim not holding up against the verse
 *     text is a defect, not a judgement call. Anything above zero is a bug.
 *  2. Suggestions per 1,000 words. This is the trust number. An engine that
 *     speaks constantly gets ignored however often it is right, and quote
 *     mode earns its keep by being quiet.
 *  3. Concentration. If a few celebrated verses are most of the output, the
 *     engine is pattern-matching fame rather than hearing a reading -- the
 *     same failure the thematic design expects and plans to suppress.
 *  4. Corroboration. Weak on its own (preachers quote without citing), but a
 *     number to watch between changes.
 *
 * Precision is NOT here, and cannot be: nothing in the data says which verses
 * were actually read aloud. The sample file is how that gets answered.
 *
 *   pnpm --filter @qworship/server measure:quote-mode
 *   pnpm --filter @qworship/server measure:quote-mode --sample 120 --out judge.json
 */

const flagValue = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};
const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : "—");

interface Row {
  sermonId: string;
  words: number;
  suggestions: Suggestion[];
}

async function run() {
  const sampleSize = Number(flagValue("sample") ?? 0);
  const outPath = flagValue("out");
  if (sampleSize && !outPath) {
    console.error("--sample needs --out <file>: the sample contains transcript text.");
    process.exit(1);
  }

  await connectDB();
  console.log("\nBuilding the KJV index...");
  await kjvQuoteIndex.ensureBuilt();

  const sermons = await SermonTranscript.find({ "segments.0": { $exists: true } })
    .select("segments references wordCount source")
    .lean();

  console.log(`Replaying ${sermons.length} sermons.\n`);

  const rows: Row[] = [];
  let totalWords = 0;
  let verified = 0;
  let unverified = 0;
  let corroborated = 0;
  const byVerse = new Map<string, number>();
  const byRunLength = new Map<number, number>();

  for (const sermon of sermons) {
    const suggestions = replaySermon(sermon.segments ?? []);
    const words = sermon.wordCount ?? 0;
    totalWords += words;
    rows.push({ sermonId: String(sermon._id), words, suggestions });

    for (const { candidate } of suggestions) {
      verifySuggestion(candidate) ? (verified += 1) : (unverified += 1);
      if (corroboratedByCitation(candidate, sermon.references ?? [])) corroborated += 1;
      const key = `${candidate.book} ${candidate.chapter}:${candidate.verse}`;
      byVerse.set(key, (byVerse.get(key) ?? 0) + 1);
      // Bucketed, since the exact count matters less than the shape.
      const bucket = candidate.consecutiveWords >= 15 ? 15 : candidate.consecutiveWords;
      byRunLength.set(bucket, (byRunLength.get(bucket) ?? 0) + 1);
    }
  }

  const all = rows.flatMap((r) => r.suggestions);
  const spoke = rows.filter((r) => r.suggestions.length > 0).length;

  console.log(`${all.length} suggestions across ${sermons.length} sermons, ${totalWords.toLocaleString()} words.\n`);
  console.log(`  UNVERIFIED           ${unverified}${unverified ? "   <-- A DEFECT: the matched words are not in the verse it named" : "   (every suggestion's evidence holds up)"}`);
  console.log(`  verified             ${verified} (${pct(verified, all.length)})`);
  console.log(`  per 1,000 words      ${totalWords ? ((all.length / totalWords) * 1000).toFixed(2) : "—"}`);
  console.log(`  sermons that spoke   ${spoke} (${pct(spoke, sermons.length)}), silent ${sermons.length - spoke}`);
  console.log(`  corroborated         ${corroborated} (${pct(corroborated, all.length)}) by a spoken citation of the same chapter`);

  console.log(`\n  consecutive words matched`);
  for (const bucket of [...byRunLength.keys()].sort((a, b) => a - b)) {
    const n = byRunLength.get(bucket)!;
    const label = bucket >= 15 ? "15+" : String(bucket);
    console.log(`    ${label.padStart(3)}  ${String(n).padStart(5)}  ${pct(n, all.length).padStart(6)}  ${"#".repeat(Math.round((n / all.length) * 50))}`);
  }

  const ranked = [...byVerse.entries()].sort((a, b) => b[1] - a[1]);
  const top10 = ranked.slice(0, 10).reduce((sum, [, n]) => sum + n, 0);
  console.log(`\n  ${ranked.length} distinct verses suggested; the top 10 are ${pct(top10, all.length)} of all suggestions`);
  for (const [verse, n] of ranked.slice(0, 10)) {
    console.log(`    ${String(n).padStart(4)}  ${verse}`);
  }

  const noisiest = [...rows].sort((a, b) => b.suggestions.length - a.suggestions.length).slice(0, 5);
  console.log(`\n  busiest sermons (suggestions / words)`);
  for (const r of noisiest) {
    console.log(`    ${String(r.suggestions.length).padStart(4)} / ${String(r.words).padStart(6)}   ${r.sermonId}`);
  }

  if (sampleSize && outPath) {
    // Evenly spread rather than the first N, so the file is not all one
    // sermon, and shuffled by stride rather than at random so the same run
    // produces the same sample twice.
    const stride = Math.max(1, Math.floor(all.length / sampleSize));
    const sample = all.filter((_, i) => i % stride === 0).slice(0, sampleSize);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        sample.map((s) => ({
          reference: `${s.candidate.book} ${s.candidate.chapter}:${s.candidate.verse}${s.candidate.verseEnd ? `-${s.candidate.verseEnd}` : ""}`,
          consecutiveWords: s.candidate.consecutiveWords,
          startsAtVerseStart: s.candidate.startsAtVerseStart,
          heard: s.candidate.matchedText,
          verseText: s.candidate.text,
          verified: verifySuggestion(s.candidate),
          // Filled in by a person: was the preacher actually reading this?
          correct: null,
        })),
        null,
        2,
      ),
    );
    console.log(`\n  Wrote ${sample.length} suggestions to ${outPath} for judging.`);
    console.log(`  It contains transcript text. Keep it out of the repo.`);
  }

  console.log();
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
