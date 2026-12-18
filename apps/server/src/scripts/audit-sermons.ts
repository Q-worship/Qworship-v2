import dotenv from "dotenv";
import { connectDB } from "../core/db.js";
import { SermonTranscript, RETENTION_DAYS } from "../modules/sermons/sermon.model.js";

dotenv.config();

/**
 * READ ONLY. What the captured sermon corpus actually contains.
 *
 * Written because the question "how many sermons do we hold" had no answer.
 * Capture has been on since October and nothing reported on it, which is also
 * how a design note came to record that no transcript was stored at all.
 *
 * It prints counts and dates only — never a line of anybody's sermon. The
 * whole point of this file is to be runnable against production without
 * putting what a pastor said on a terminal.
 *
 * Run with: pnpm --filter @qworship/server audit:sermons
 */

const DAY = 24 * 60 * 60 * 1000;
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

async function run() {
  await connectDB();

  const total = await SermonTranscript.countDocuments();
  if (total === 0) {
    console.log("\nNo sermons are stored.\n");
    return;
  }

  const [agg] = await SermonTranscript.aggregate([
    {
      $group: {
        _id: null,
        words: { $sum: "$wordCount" },
        maxWords: { $max: "$wordCount" },
        segments: { $sum: { $size: { $ifNull: ["$segments", []] } } },
        first: { $min: "$createdAt" },
        last: { $max: "$createdAt" },
      },
    },
  ]);

  const live = await SermonTranscript.countDocuments({ source: "live" });
  const recording = await SermonTranscript.countDocuments({ status: "recording" });
  const withManuscript = await SermonTranscript.countDocuments({ manuscriptStatus: "ready" });
  const approved = await SermonTranscript.countDocuments({ approvedAt: { $exists: true, $ne: null } });
  const unattributed = await SermonTranscript.countDocuments({
    $or: [{ organizationId: null }, { organizationId: { $exists: false } }],
  });
  const unstamped = await SermonTranscript.countDocuments({ retainUntil: { $exists: false } });
  const churches = (await SermonTranscript.distinct("organizationId")).filter(Boolean).length;
  const users = (await SermonTranscript.distinct("userId")).length;

  console.log(`\n${total} sermons stored, ${users} users, ${churches} churches.\n`);
  console.log(`  live capture      ${live} (${pct(live, total)})`);
  console.log(`  still recording   ${recording}${recording ? "   <-- a session that was never closed" : ""}`);
  console.log(`  manuscript ready  ${withManuscript}, approved ${approved}`);
  console.log(`  words             ${(agg?.words ?? 0).toLocaleString()} total, longest ${(agg?.maxWords ?? 0).toLocaleString()}`);
  console.log(`  segments          ${(agg?.segments ?? 0).toLocaleString()}`);
  console.log(`  first / last      ${agg?.first?.toISOString().slice(0, 10)} / ${agg?.last?.toISOString().slice(0, 10)}`);

  // The two columns the engine work depends on.
  console.log(`\n  no church         ${unattributed} (${pct(unattributed, total)})  — cannot be sliced by church or plan`);
  console.log(`  no retainUntil    ${unstamped} (${pct(unstamped, total)})  — held indefinitely; backfill:sermon-retention stamps these`);

  // What retention will take, so the number is seen before it happens.
  const cutoff = new Date(Date.now() - RETENTION_DAYS * DAY);
  const olderThanRetention = await SermonTranscript.countDocuments({
    $or: [{ endedAt: { $lt: cutoff } }, { endedAt: { $exists: false }, createdAt: { $lt: cutoff } }],
  });
  const approvedAndOld = await SermonTranscript.countDocuments({
    approvedAt: { $exists: true, $ne: null },
    $or: [{ endedAt: { $lt: cutoff } }, { endedAt: { $exists: false }, createdAt: { $lt: cutoff } }],
  });
  console.log(`\nRetention is ${RETENTION_DAYS} days.`);
  console.log(`  already older     ${olderThanRetention} (${pct(olderThanRetention, total)}) — these expire as soon as they are stamped`);
  console.log(`  of those, approved ${approvedAndOld}${approvedAndOld ? "   <-- an approved manuscript a pastor would lose" : ""}`);
  console.log();
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
