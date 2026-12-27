import dotenv from "dotenv";
import fs from "fs";
import { connectDB } from "../core/db.js";
import { SermonTranscript } from "../modules/sermons/sermon.model.js";
import { ThematicEngine } from "../modules/bible/semantic/thematicEngine.js";
import { verseIndexStatus } from "../modules/bible/semantic/verseSearch.service.js";
import { kjvQuoteIndex } from "../modules/bible/handsfreeBible/kjvQuoteIndex.js";
import { replaySermon } from "../modules/bible/handsfreeBible/quoteReplay.js";

dotenv.config();

/**
 * READ ONLY. What the contextual engine would have said across real sermons.
 *
 * The engine's own tests prove WHEN it speaks. Only this says whether what it
 * says is worth reading, and it is the whole reason the corpus was made safe
 * to keep.
 *
 * SLOW, AND SAMPLED BY DEFAULT. Every window is an embedding plus a scan of
 * 31,103 vectors — tens of milliseconds each, and the corpus holds some
 * 200,000 windows, so the full run is hours rather than minutes. Twenty
 * sermons is enough to see the shape; `--sermons 0` runs the lot, and should
 * be left overnight.
 *
 * Numbers only by default — no sermon text — so it can be run against
 * production. `--out <file>` writes a judging file, which does contain
 * transcript text and is gitignored.
 *
 * READ IT IN THIS ORDER:
 *
 *  1. Suggestions per sermon. THE trust number. Three or four across an hour
 *     is an assistant; thirty is wallpaper an operator learns to ignore, and
 *     that costs quote mode its credibility too since they share a panel.
 *  2. Silent sermons. Some silence is correct — not every sermon has a
 *     thematic anchor — but if most are silent the trigger is too strict to
 *     be worth building on.
 *  3. Overlap with quote mode. A suggestion of the verse the preacher is
 *     plainly READING is not contextual suggestion, it is a worse version of
 *     the engine that already works. High overlap means this adds nothing.
 *  4. Concentration. A handful of famous verses dominating means it is
 *     matching fame, not listening.
 *
 *   pnpm --filter @qworship/server measure:thematic
 *   pnpm --filter @qworship/server measure:thematic --sermons 50 --out judge-thematic.json
 *   pnpm --filter @qworship/server measure:thematic --no-quote   (drops the
 *     also-quoted column to fit a smaller machine; see below)
 */

const flagValue = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
};
const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : "—");

interface Sample {
  reference: string;
  windowsHeld: number;
  heldSeconds: number;
  score: number;
  verseText: string;
  /** The speech that earned it, for a person to judge against. */
  heardAround: string;
  alsoQuoted: boolean;
  correct: null;
}

async function run() {
  const sermonLimit = Number(flagValue("sermons") ?? 20);
  const outPath = flagValue("out");
  /**
   * The also-quoted comparison costs a second index: ~80 MB of shingles plus
   * its own parse of kjv.json, on top of the 48 MB snapshot and the ONNX
   * runtime. On a machine with little free memory that is the difference
   * between a run and an OOM kill, and the rest of the numbers are still worth
   * having without it.
   */
  const compareQuote = !process.argv.includes("--no-quote");
  /**
   * Overrides, so a candidate setting can be COSTED against the corpus without
   * shipping it first. Every tuning change in this engine has traded accuracy
   * against volume, and the trade is only visible here.
   */
  const windowWords = Number(flagValue("window") ?? 0);
  const strideWords = Number(flagValue("stride") ?? 0);
  const minWindowsHeld = Number(flagValue("held") ?? 0);
  const maxWindowScore = Number(flagValue("ceiling") ?? 0);

  await connectDB();

  const status = await verseIndexStatus();
  console.log(`\n  index: ${status.embedded.toLocaleString()} verses, ${status.model}, ${status.dims}d`);
  if (status.embedded < 25_000) {
    console.log(
      `  Only ${status.embedded.toLocaleString()} verses are embedded, so these results mean little.` +
        `\n  Finish the index first: pnpm --filter @qworship/server embed:kjv --apply\n`,
    );
    if (status.embedded === 0) return;
  }

  // Longest sermons first: a two-minute test session tells us nothing about an
  // engine whose whole premise is evidence accumulating over time.
  const sermons = await SermonTranscript.find({ "segments.20": { $exists: true } })
    .select("segments references wordCount")
    .sort({ wordCount: -1 })
    .limit(sermonLimit > 0 ? sermonLimit : 0)
    .lean();

  const overrides = [
    windowWords ? `window ${windowWords}` : "",
    strideWords ? `stride ${strideWords}` : "",
    minWindowsHeld ? `held ${minWindowsHeld}` : "",
    maxWindowScore ? `ceiling ${maxWindowScore}` : "",
  ].filter(Boolean);
  console.log(
    `  replaying ${sermons.length} sermons (longest first)` +
      `${compareQuote ? "" : ", without the quote-mode comparison"}` +
      `${overrides.length ? `\n  OVERRIDES: ${overrides.join(", ")} (defaults otherwise)` : ""}\n`,
  );
  if (compareQuote) await kjvQuoteIndex.ensureBuilt();

  let utterances = 0;
  let evaluations = 0;
  let skipped = 0;
  let totalWords = 0;
  let spoke = 0;
  const perSermon: number[] = [];
  const byVerse = new Map<string, { n: number; corroborated: number }>();
  const byHeld = new Map<number, number>();
  const samples: Sample[] = [];
  let overlapWithQuote = 0;
  let total = 0;
  const started = Date.now();

  for (const [index, sermon] of sermons.entries()) {
    const segments = sermon.segments ?? [];
    // What quote mode would have found, so "it only repeats the reading" can
    // be measured rather than assumed.
    const quoted = compareQuote
      ? new Set(
          replaySermon(segments).map(
            (s) => `${s.candidate.book} ${s.candidate.chapter}:${s.candidate.verse}`,
          ),
        )
      : new Set<string>();

    const engine = new ThematicEngine({
      ...(windowWords ? { windowWords } : {}),
      ...(strideWords ? { strideWords } : {}),
      ...(minWindowsHeld ? { minWindowsHeld } : {}),
      ...(maxWindowScore ? { maxWindowScore } : {}),
    });
    const suggestedHere = new Set<string>();
    let sermonCount = 0;

    for (const segment of segments) {
      const at = segment.at ? new Date(segment.at).getTime() : utterances * 5000;
      const out = await engine.observeUtterance(segment.text ?? "", at);
      utterances += 1;
      for (const suggestion of out) {
        const ref = `${suggestion.book} ${suggestion.chapter}:${suggestion.verse}`;
        // One sermon suggesting the same verse on consecutive windows is one
        // suggestion to an operator, not many: the pill simply stays up.
        if (suggestedHere.has(ref)) continue;
        suggestedHere.add(ref);
        sermonCount += 1;
        total += 1;

        const row = byVerse.get(ref) ?? { n: 0, corroborated: 0 };
        row.n += 1;
        const cited = (sermon.references ?? []).some(
          (r: any) => r.book?.toLowerCase() === suggestion.book.toLowerCase() && r.chapter === suggestion.chapter,
        );
        if (cited) row.corroborated += 1;
        byVerse.set(ref, row);

        const bucket = Math.min(suggestion.windowsHeld, 10);
        byHeld.set(bucket, (byHeld.get(bucket) ?? 0) + 1);
        if (quoted.has(ref)) overlapWithQuote += 1;

        if (outPath) {
          samples.push({
            reference: ref,
            windowsHeld: suggestion.windowsHeld,
            heldSeconds: Math.round(suggestion.heldMs / 1000),
            score: Number(suggestion.score.toFixed(3)),
            verseText: suggestion.text,
            heardAround: (segment.text ?? "").slice(0, 300),
            alsoQuoted: quoted.has(ref),
            correct: null,
          });
        }
      }
    }

    // The engine scores once per STRIDE of new words, not once per utterance,
    // so the two are different numbers and the cheap one is not the one that
    // matters. This line reported utterances as windows until 2026-12-23.
    evaluations += engine.evaluations;
    skipped += engine.skipped;
    totalWords += sermon.wordCount ?? 0;
    perSermon.push(sermonCount);
    if (sermonCount > 0) spoke += 1;
    process.stdout.write(
      `\r  ${index + 1}/${sermons.length} sermons, ${total} suggestions, ${Math.round((Date.now() - started) / 1000)}s   `,
    );
  }

  const median = [...perSermon].sort((a, b) => a - b)[Math.floor(perSermon.length / 2)] ?? 0;
  console.log(`\n\n${total} suggestions across ${sermons.length} sermons, ${totalWords.toLocaleString()} words.\n`);
  console.log(`  per sermon           ${(total / (sermons.length || 1)).toFixed(1)} mean, ${median} median`);
  console.log(`  per 1,000 words      ${totalWords ? ((total / totalWords) * 1000).toFixed(2) : "—"}`);
  console.log(`  sermons that spoke   ${spoke} (${pct(spoke, sermons.length)}), silent ${sermons.length - spoke}`);
  console.log(`  utterances heard     ${utterances.toLocaleString()}`);
  console.log(`  windows SCORED       ${evaluations.toLocaleString()}   <-- embeddings, i.e. the cost`);
  console.log(
    `  windows IGNORED      ${skipped.toLocaleString()} (${pct(skipped, evaluations)})` +
      `   <-- too close to the speech: reciting, not teaching`,
  );
  console.log(
    compareQuote
      ? `  ALSO QUOTED          ${overlapWithQuote} (${pct(overlapWithQuote, total)})` +
          `   <-- high means it is repeating the reading quote mode already finds`
      : `  ALSO QUOTED          not measured (--no-quote)`,
  );

  console.log(`\n  windows held when it surfaced`);
  for (const bucket of [...byHeld.keys()].sort((a, b) => a - b)) {
    const n = byHeld.get(bucket)!;
    console.log(
      `    ${(bucket >= 10 ? "10+" : String(bucket)).padStart(3)}  ${String(n).padStart(5)}  ${pct(n, total).padStart(6)}`,
    );
  }

  const ranked = [...byVerse.entries()].sort((a, b) => b[1].n - a[1].n);
  const top10 = ranked.slice(0, 10).reduce((sum, [, v]) => sum + v.n, 0);
  console.log(`\n  ${ranked.length} distinct verses; the top 10 are ${pct(top10, total)} of all suggestions`);
  console.log(`       n  corrob.  verse`);
  for (const [ref, v] of ranked.slice(0, 15)) {
    console.log(`    ${String(v.n).padStart(4)}  ${pct(v.corroborated, v.n).padStart(7)}  ${ref}`);
  }

  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify(samples, null, 2));
    console.log(`\n  Wrote ${samples.length} suggestions to ${outPath} for judging.`);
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
