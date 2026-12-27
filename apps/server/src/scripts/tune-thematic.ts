import fs from "fs";
import { searchVersesByMeaning } from "../modules/bible/semantic/verseSearch.service.js";
import { passageVotes, type RankedCandidate } from "../modules/bible/semantic/thematicTracker.js";
import {
  ThematicEngine,
  THEMATIC_WINDOW_WORDS,
  THEMATIC_STRIDE_WORDS,
} from "../modules/bible/semantic/thematicEngine.js";

/**
 * READ ONLY, NO DATABASE. Tune the tracker against speech we know the answer to.
 *
 * The live test on 2026-12-23 gave two results worth explaining: a forgiveness
 * script surfaced Matthew 6:14 -- correct -- but only after ~400 words against
 * a floor of 135, and an anxiety script surfaced nothing at all. Both point at
 * the tracker rather than the search, so this separates the two.
 *
 * HOW IT IS FAST ENOUGH TO SWEEP. Every window is embedded and scored ONCE,
 * with a wide limit, and the resulting rankings are replayed through each
 * tracker configuration. `ThematicTracker` is pure, so a configuration costs
 * microseconds -- the whole grid costs one pass of the expensive half. This is
 * the split the engine was built around; here it pays for itself.
 *
 * WHAT IT REPORTS, per configuration: the word count at which each script
 * first surfaced anything, and what it surfaced. First-surfacing word count is
 * the number that matters -- a suggestion that arrives after the preacher has
 * moved on is not a suggestion, and 400 words is most of a point.
 *
 *   pnpm --filter @qworship/server tune:thematic
 */

/** Spoken-paraphrase scripts, with the verses a person would accept. */
const SCRIPTS: Array<{ name: string; want: string[]; text: string }> = [
  {
    name: "forgiveness",
    want: ["Matthew 18:21", "Matthew 18:22", "Matthew 18:35", "Luke 17:3", "Luke 17:4",
           "Colossians 3:13", "Matthew 6:14", "Matthew 6:15", "Ephesians 4:32", "Mark 11:25", "Mark 11:26"],
    text: `I want to talk about what it actually costs to forgive someone. Not the easy kind,
      where somebody steps on your foot in the car park and says sorry and you both laugh about it.
      I mean the person who hurt you on purpose. Who knew exactly what they were doing when they did
      it, who watched it land, and who has never once admitted that it happened. Peter came and asked
      how many times he was supposed to let something go. And you can hear in the question that he
      thought he was being generous. He picked a number he thought was above average. And the answer
      he got back was a number so large that it was not really a number at all. It was saying: stop
      counting. Because the moment you are counting, you have not actually forgiven anybody. You are
      keeping a ledger and you are calling it grace. And I know that some people in this room have
      been carrying a debt somebody owes them for fifteen years. You can recite it. You know the date.
      You have rehearsed the speech you would give if they ever picked up the phone. But that debt is
      not sitting on them. They are asleep. They are fine. They have forgotten. That debt is sitting
      on you, and you pick it up every single morning, and it is heavy. The man in the story was
      forgiven an amount he could never have repaid in ten lifetimes. And he walked out of that room,
      straight into the street, and found somebody who owed him a day's wages, and took him by the
      throat. And we read that and we think, what a monster. And then we go home and we do exactly
      the same thing, and we call it having standards.`,
  },
  {
    name: "worship-register",
    // The engine should say NOTHING here. This is the failure the corpus
    // replay is full of: ordinary devotional register, about no subject in
    // particular, answered with thanksgiving formulae. An empty `want` means
    // any suggestion at all is wrong.
    want: [],
    text: `Father we just want to thank you this morning. We thank you for your goodness, we thank
      you for your mercy, we give you all the praise and all the glory. We lift up your holy name
      together. We are grateful, Lord, for every blessing, and we come before you with thanksgiving
      in our hearts. We bless you and we magnify you this morning. We pray for one another, Lord, we
      remember each other before you. We give thanks always for this congregation, for every family
      represented here, and we ask your continued favour upon them. Lord we praise you, we exalt you,
      we worship you. Thank you for your faithfulness, thank you for your kindness, thank you for
      bringing us here today. We give you honour. We give you praise. In everything we give thanks.
      We are so glad to be in your presence this morning and we welcome your spirit among us.`,
  },
  {
    name: "anxiety-plain",
    // "Verses a pastor would accept", NOT "verses a developer predicted". The
    // first version of this list held only the famous New Testament answers,
    // so Psalms 55:5 ("Fearfulness and trembling are come upon me"),
    // Deuteronomy 1:29 ("Dread not, neither be afraid") and Psalms 3:6 were
    // all scored as failures when the engine was in fact answering well. A
    // ground truth that marks real hits wrong is worse than none: it sent this
    // work chasing a retrieval problem that was partly a bookkeeping one.
    want: ["Philippians 4:6", "Philippians 4:7", "Matthew 6:25", "Matthew 6:27", "Matthew 6:31",
           "Matthew 6:34", "1 Peter 5:7", "Psalms 55:22", "John 14:27", "Isaiah 41:10",
           "Psalms 55:4", "Psalms 55:5", "Psalms 3:6", "Psalms 88:15", "Deuteronomy 1:29",
           "Deuteronomy 31:6", "Deuteronomy 31:8", "Joshua 1:9", "Isaiah 41:13", "Psalms 56:3",
           "Psalms 94:19", "Psalms 34:4", "2 Timothy 1:7", "John 14:1"],
    // The same sermon said the way people actually preach it: the words worry,
    // anxious, afraid and peace are spoken out loud rather than danced around.
    text: `I want to talk about worry this morning. Not fear of something in particular, but the
      low constant anxiety that sits on a person all week. Some of you are worried about money. Some
      of you are worried about a child who will not speak to you. Some of you are afraid of a
      diagnosis you have not told anybody about. And worry feels like responsibility. It feels like
      the thing a serious person does. But our Lord asks a question about it that is almost rude in
      how simple it is: which of you by worrying can add a single hour to your life? Not one. Worry
      has never added an hour to anybody. It only takes them. He points at birds, who do not sow or
      reap, and he says your heavenly Father feeds them. He points at flowers that are here today and
      gone tomorrow, and he says even Solomon in all his glory was not dressed like one of these. And
      then he says do not be anxious about tomorrow. We are told instead to pray. To be anxious for
      nothing, but in everything, by prayer and supplication, with thanksgiving, to let our requests
      be made known to God. And what we are promised back is not that the problem goes away. We are
      promised peace. A peace that passes understanding, that does not make sense given the
      circumstances, and that guards your heart and your mind.`,
  },
  {
    name: "anxiety-oblique",
    want: ["Philippians 4:6", "Philippians 4:7", "Matthew 6:25", "Matthew 6:27", "Matthew 6:31",
           "Matthew 6:34", "1 Peter 5:7", "Psalms 55:22", "John 14:27", "Isaiah 41:10",
           "Psalms 55:4", "Psalms 55:5", "Psalms 3:6", "Psalms 88:15", "Deuteronomy 1:29",
           "Deuteronomy 31:6", "Deuteronomy 31:8", "Joshua 1:9", "Isaiah 41:13", "Psalms 56:3",
           "Psalms 94:19", "Psalms 34:4", "2 Timothy 1:7", "John 14:1"],
    text: `Some of you did not sleep last night. You lay there and ran the numbers again, and the
      numbers did not change, and you ran them again anyway. You are not here this morning because
      you are faithless. You are here because you are tired. There is a particular kind of fear that
      does not announce itself. It does not look like panic. It looks like a very responsible person
      making a list at two in the morning. And Scripture does not tell that person to toughen up. It
      tells them to hand it over. To take the thing that is sitting on their chest and put it into
      the hands of someone who is actually able to carry it. Not because the problem is small.
      Because you are not the one holding the world together. And what you are promised in return is
      not an answer. It is a peace that does not make sense given your circumstances. I cannot tell
      you this morning that the thing you are afraid of will not happen. I can tell you that you are
      not carrying it by yourself, and that worrying about tomorrow has never once added a single
      hour to anybody's life. Not one. It only takes hours away from today.`,
  },
];

/** How many candidates to fetch per window: wide enough to sweep topK. */
const FETCH = 60;
/** Real transcript segments average ~11.5 words. */
const UTTERANCE_WORDS = 12;

interface Window { atWord: number; ranked: RankedCandidate[] }

/** Replay the engine's windowing and score each window ONCE. */
async function windowsFor(text: string, stride: number, windowWords: number): Promise<Window[]> {
  const all = text.trim().split(/\s+/).filter(Boolean);
  const windows: Window[] = [];
  let words: string[] = [];
  let sinceEval = 0;

  for (let i = 0; i < all.length; i += UTTERANCE_WORDS) {
    const incoming = all.slice(i, i + UTTERANCE_WORDS);
    words = [...words, ...incoming].slice(-windowWords);
    sinceEval += incoming.length;
    if (words.length < windowWords / 3) continue;
    if (sinceEval < stride) continue;
    sinceEval = 0;
    const hits = await searchVersesByMeaning(words.join(" "), { limit: FETCH, minScore: 0 });
    windows.push({
      atWord: Math.min(i + incoming.length, all.length),
      ranked: hits.map((h) => ({ book: h.book, chapter: h.chapter, verse: h.verse, text: h.text, score: h.score })),
    });
    process.stdout.write(`\r  scoring windows… ${windows.length}   `);
  }
  return windows;
}

const ref = (c: { book: string; chapter: number; verse: number }) => `${c.book} ${c.chapter}:${c.verse}`;

async function run() {
  // WINDOW SIZE is the axis that was never swept, and the one most likely to
  // matter: a long window embeds to an AVERAGE meaning. `embedding.service.ts`
  // records Philippians 4:6 at 0.44 for the query "worry and anxiety" -- three
  // words. Spread the same signal across 120 words of birds, flowers, money
  // and a diagnosis and it is one-120th of the vector, which is the mechanism
  // that would make every long window look like generic devotional speech.
  const SETTINGS: Array<{ window: number; stride: number }> = [
    { window: 30, stride: 15 },
    { window: 45, stride: 20 },
    { window: 60, stride: 25 },
    { window: 120, stride: THEMATIC_STRIDE_WORDS },
  ];
  const scored = new Map<string, Window[]>();
  for (const cfg of SETTINGS) {
    for (const script of SCRIPTS) {
      scored.set(`${script.name}@${cfg.window}`, await windowsFor(script.text, cfg.stride, cfg.window));
    }
  }
  process.stdout.write("\r".padEnd(40) + "\r");

  // What the search ALONE thinks, before the tracker has any say. If the
  // wanted verse never appears here, no amount of tracker tuning reaches it
  // and the problem is retrieval or the script, not the gate.
  console.log("\n  RETRIEVAL, ignoring the tracker entirely\n");
  for (const script of SCRIPTS) {
    const ws = scored.get(`${script.name}@${THEMATIC_WINDOW_WORDS}`)!;
    const bestRank = ws.map((w) => {
      const at = w.ranked.findIndex((c) => script.want.includes(ref(c)));
      return at < 0 ? Infinity : at + 1;
    });
    const everTop8 = bestRank.filter((r) => r <= 8).length;
    const everTop20 = bestRank.filter((r) => r <= 20).length;
    console.log(`  ${script.name.padEnd(12)} ${ws.length} windows; a wanted verse was in the top 8 in ${everTop8}, top 20 in ${everTop20}`);
    console.log(`  ${"".padEnd(12)} best rank per window: ${bestRank.map((r) => (r === Infinity ? "-" : r)).join(" ")}`);
    const first = ws[0];
    if (first) {
      console.log(`  ${"".padEnd(12)} window 1 top 5: ${first.ranked.slice(0, 5).map((c) => `${ref(c)} ${c.score.toFixed(2)}`).join(", ")}`);
    }
    // Per-verse trajectories. The aggregate "best rank per window" hides the
    // question that actually decides whether anything surfaces: does ONE verse
    // persist, or does the best verse MIGRATE while the theme stays put?
    console.log(`  ${"".padEnd(12)} rank per window, per wanted verse (- = outside top ${FETCH}):`);
    for (const want of script.want) {
      const trail = ws.map((w) => {
        const at = w.ranked.findIndex((c) => ref(c) === want);
        return at < 0 ? "  -" : String(at + 1).padStart(3);
      });
      if (trail.every((t) => t === "  -")) continue;
      console.log(`  ${"".padEnd(14)}${want.padEnd(18)} ${trail.join(" ")}`);
    }
    // And what the tracker is actually chewing on: the top-8 membership churn.
    const churn = ws.map((w, i) => {
      if (i === 0) return "—";
      const prev = new Set(ws[i - 1].ranked.slice(0, 8).map(ref));
      const now = ws[i].ranked.slice(0, 8).map(ref);
      return `${now.filter((r) => prev.has(r)).length}/8`;
    });
    console.log(`  ${"".padEnd(12)} top-8 survivors from previous window: ${churn.join(" ")}`);
  }

  // ── THE SHIPPED ENGINE, over the same speech ───────────────────────────
  //
  // Not a sweep of hypothetical tracker settings: `ThematicEngine` itself,
  // with its own windowing, its own stride and its own ceiling, fed utterances
  // the size real transcript segments are. A sweep driving ThematicTracker
  // directly cannot see the ceiling at all, and would report behaviour the
  // engine does not have.
  console.log("\n  THE SHIPPED ENGINE — what it would actually have said\n");
  for (const script of SCRIPTS) {
    const all = script.text.trim().split(/\s+/).filter(Boolean);
    const engine = new ThematicEngine();
    let firstAt: number | null = null;
    let firstRefs: string[] = [];
    let firstCorrect = false;
    const timeline: string[] = [];
    let lastKey = "";

    for (let i = 0; i < all.length; i += UTTERANCE_WORDS) {
      const spoken = all.slice(i, i + UTTERANCE_WORDS).join(" ");
      const atWord = Math.min(i + UTTERANCE_WORDS, all.length);
      const out = await engine.observeUtterance(spoken, atWord * 1000);
      const key = out.map(ref).join("|");
      if (key !== lastKey) {
        lastKey = key;
        if (out.length > 0) {
          timeline.push(`${atWord}w: ${out.map(ref).join(", ")}`);
          if (firstAt === null) {
            firstAt = atWord;
            firstRefs = out.map(ref);
            firstCorrect = out.some((o) => script.want.includes(ref(o)));
          }
        } else {
          timeline.push(`${atWord}w: (cleared)`);
        }
      }
    }

    const verdict =
      script.want.length === 0
        ? firstAt === null
          ? "CORRECT — stayed silent, as it should"
          : `WRONG — should have said nothing, said ${firstRefs[0]}`
        : firstAt === null
          ? "silent — said nothing at all"
          : firstCorrect
            ? `CORRECT at ${firstAt}w`
            : `at ${firstAt}w but not a wanted verse`;
    console.log(`   ${script.name.padEnd(18)} ${verdict}`);
    console.log(`   ${"".padEnd(18)} scored ${engine.evaluations} windows, ignored ${engine.skipped} as reciting`);
    for (const line of timeline.slice(0, 6)) console.log(`   ${"".padEnd(20)}${line}`);
    if (timeline.length > 6) console.log(`   ${"".padEnd(20)}… ${timeline.length - 6} more changes`);
    console.log("");
  }

  // Does a shorter window actually RETRIEVE better? The sweep above can only
  // show what the tracker let through.
  // ── AGREEMENT ─────────────────────────────────────────────────────────
  //
  // The measurement the whole gate rests on: not "how close is the nearest
  // verse" but "do several verses that say DIFFERENT things agree on a
  // passage". Counted by the tracker's own `passageVotes`, so this reports the
  // rule the engine actually applies — an earlier version of this report
  // carried its own copy, counted raw same-chapter members, and so credited
  // Revelation 3's three identical verses with 3 votes where the engine gives
  // them 1.
  console.log("\n  AGREEMENT — do candidates that say different things back one passage?\n");
  console.log("   script             mean largest agreeing group (top 8)   windows with a group >= 2");
  for (const script of SCRIPTS) {
    const ws = scored.get(`${script.name}@${THEMATIC_WINDOW_WORDS}`)!;
    const sizes = ws.map((w) => Math.max(1, ...passageVotes(w.ranked.slice(0, 8)).values()));
    const mean = sizes.reduce((a, b) => a + b, 0) / (sizes.length || 1);
    console.log(
      `   ${script.name.padEnd(18)} ${mean.toFixed(2).padStart(4)}` +
        `                                 ${sizes.filter((n) => n >= 2).length}/${sizes.length}` +
        `   [${sizes.join(" ")}]`,
    );
  }

  console.log("\n  BEST RANK OF A WANTED VERSE, per window size (lower is better)\n");
  for (const script of SCRIPTS) {
    const rows = SETTINGS.map((cfg) => {
      const ws = scored.get(`${script.name}@${cfg.window}`)!;
      const ranks = ws.map((w) => {
        const at = w.ranked.findIndex((c) => script.want.includes(ref(c)));
        return at < 0 ? Infinity : at + 1;
      });
      const inTop8 = ranks.filter((r) => r <= 8).length;
      const best = Math.min(...ranks);
      return `w${String(cfg.window).padStart(3)}: top8 in ${inTop8}/${ranks.length}, best ${best === Infinity ? "-" : best}`;
    });
    console.log(`   ${script.name.padEnd(16)} ${rows.join("  |  ")}`);
  }
  console.log("\n  OK = a verse a person would accept was among what surfaced.\n");
}

run().then(() => process.exit(0));
