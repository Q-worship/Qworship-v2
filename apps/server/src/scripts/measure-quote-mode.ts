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
  /** Per verse: how often suggested, and how often a citation backed it. */
  const byVerse = new Map<string, { n: number; corroborated: number }>();
  /** Per run length: the same, plus how often the match began at the verse's first word. */
  const byRunLength = new Map<number, { n: number; corroborated: number; fromStart: number }>();

  for (const sermon of sermons) {
    const suggestions = replaySermon(sermon.segments ?? []);
    const words = sermon.wordCount ?? 0;
    totalWords += words;
    rows.push({ sermonId: String(sermon._id), words, suggestions });

    for (const { candidate } of suggestions) {
      verifySuggestion(candidate) ? (verified += 1) : (unverified += 1);
      const backed = corroboratedByCitation(candidate, sermon.references ?? []);
      if (backed) corroborated += 1;

      const key = `${candidate.book} ${candidate.chapter}:${candidate.verse}`;
      const verse = byVerse.get(key) ?? { n: 0, corroborated: 0 };
      verse.n += 1;
      if (backed) verse.corroborated += 1;
      byVerse.set(key, verse);

      // Bucketed, since the exact count matters less than the shape.
      const bucket = candidate.consecutiveWords >= 15 ? 15 : candidate.consecutiveWords;
      const run = byRunLength.get(bucket) ?? { n: 0, corroborated: 0, fromStart: 0 };
      run.n += 1;
      if (backed) run.corroborated += 1;
      if (candidate.startsAtVerseStart) run.fromStart += 1;
      byRunLength.set(bucket, run);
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

  // Run length against corroboration: does more evidence mean a better
  // suggestion? Run length is the engine's ONLY confidence signal, and the
  // whole `minConsecutiveWords` threshold rests on the assumption that it
  // tracks correctness. If corroboration is flat across the buckets, the
  // signal is not carrying what it is being asked to carry.
  console.log(`\n  consecutive words matched`);
  console.log(`    len      n   share  corrob.  from verse start`);
  for (const bucket of [...byRunLength.keys()].sort((a, b) => a - b)) {
    const row = byRunLength.get(bucket)!;
    const label = bucket >= 15 ? "15+" : String(bucket);
    console.log(
      `    ${label.padStart(3)}  ${String(row.n).padStart(5)}  ${pct(row.n, all.length).padStart(6)}  ` +
        `${pct(row.corroborated, row.n).padStart(7)}  ${pct(row.fromStart, row.n).padStart(7)}  ` +
        `${"#".repeat(Math.round((row.n / all.length) * 40))}`,
    );
  }

  // Per-verse corroboration is where liturgical speech gives itself away: a
  // verse whose words are ordinary church English ("praise the Lord, O my
  // soul", "in the name of Jesus") is suggested constantly and almost never
  // backed by anybody citing it, while a verse people actually read is both.
  const ranked = [...byVerse.entries()].sort((a, b) => b[1].n - a[1].n);
  const top10 = ranked.slice(0, 10).reduce((sum, [, v]) => sum + v.n, 0);
  console.log(`\n  ${ranked.length} distinct verses suggested; the top 10 are ${pct(top10, all.length)} of all suggestions`);
  console.log(`       n  corrob.  verse`);
  for (const [verse, v] of ranked.slice(0, 20)) {
    console.log(`    ${String(v.n).padStart(4)}  ${pct(v.corroborated, v.n).padStart(7)}  ${verse}`);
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
