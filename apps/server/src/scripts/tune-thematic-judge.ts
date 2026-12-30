import "dotenv/config";
import { ThematicEngine } from "../modules/bible/semantic/thematicEngine.js";
import { judgeWithAI } from "../modules/bible/semantic/thematicJudge.js";
import { SCRIPTS } from "./thematic-scripts.js";

/**
 * NO DATABASE. The live path -- engine plus AI judge -- over invented speech.
 *
 * Beside `tune:thematic`, which measures the engine without the judge and
 * costs nothing. This one makes real API calls, so it is run on purpose, and
 * only ever over the scripts in thematic-scripts.ts: never a church's sermon.
 *
 *   pnpm --filter @qworship/server tune:thematic-judge
 */

const UTTERANCE_WORDS = 12;
/** `--early 85` tries judging before the tracker is satisfied. */
const flag = (name: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
const EARLY = flag("--early") === undefined ? undefined : Number(flag("--early"));
/** `--only a,b` replays just those scripts, since the vendor's limit sets the pace. */
const ONLY = flag("--only")?.split(",");

/** One script start to finish, returned as text so parallel runs do not interleave. */
async function replay(script: (typeof SCRIPTS)[number]): Promise<string> {
  const lines: string[] = [];
  const latencies: number[] = [];
  let unanswered = 0;
  const engine = new ThematicEngine({
    earlyConfidence: EARLY,
    judge: async (speech, candidates) => {
      let started = Date.now();
      let verdict = await judgeWithAI(speech, candidates);
      // The vendor's per-minute limit is not what this measures, so wait it out.
      for (let retry = 0; !verdict && retry < 20; retry++) {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        started = Date.now();
        verdict = await judgeWithAI(speech, candidates);
      }
      latencies.push(Date.now() - started);
      if (!verdict) unanswered += 1;
      return verdict;
    },
  });
  const words = script.text.trim().split(/\s+/);
  lines.push(`\n  ${script.name}${script.want.length === 0 ? " (should stay silent)" : ""}`);
  let last = "";
  for (let i = 0; i < words.length; i += UTTERANCE_WORDS) {
    const at = Math.min(i + UTTERANCE_WORDS, words.length);
    const out = await engine.observeUtterance(words.slice(i, at).join(" "), at * 400);
    const line = out
      .map((s) => {
        const ref = `${s.book} ${s.chapter}:${s.verse}`;
        return `${ref} ${s.confidence ?? "?"}%${script.want.includes(ref) ? "*" : ""}`;
      })
      .join(", ");
    if (line === last) continue;
    const texts = out.map((s) => `\n             "${s.text.slice(0, 95)}"`).join("");
    last = line;
    lines.push(`    ${String(at).padStart(4)}w  ${line ? `[${engine.theme}] ${line}${texts}` : "(cleared)"}`);
  }
  lines.push(
    `          ${engine.evaluations} windows, ${engine.judgements} AI calls, ${unanswered} unanswered, ` +
      `latency ms: ${latencies.join(" ") || "-"}`,
  );
  return lines.join("\n");
}

async function run() {
  // Each script waits on its own AI calls, so all four cost about as long as one.
  const reports = await Promise.all(SCRIPTS.filter((s) => !ONLY || ONLY.includes(s.name)).map(replay));
  console.log(reports.join("\n"));
  console.log("\n  * = on the script's list of verses a pastor would accept.\n");
}

run().then(() => process.exit(0));
