import { SermonTranscript } from "./sermon.model.js";

/**
 * What retention does to a sermon whose time is up.
 *
 * Split from the sweep and kept pure so the rule can be tested without a
 * database, the way `verdictFor` is in usage/storage.guard.ts. The rule
 * decides between losing a pastor's work and keeping a permanent record of
 * what they said, so it is worth being able to assert on directly.
 */

export type RetentionVerdict = "keep" | "redact" | "delete";

/** How many sermons one tick will act on, so a backlog cannot stall the loop. */
export const SWEEP_BATCH = 200;

export interface RetainableSermon {
  retainUntil?: Date | null;
  approvedAt?: Date | null;
  redactedAt?: Date | null;
}

/**
 * Delete, strip, or leave alone.
 *
 * - No `retainUntil` is KEPT. Rows written before retention existed are not
 *   due until the backfill stamps them, and a missing date must never be read
 *   as "due now" — that would delete the whole corpus on the first tick.
 * - Not yet due is KEPT.
 * - An APPROVED manuscript is REDACTED, never deleted: the spoken transcript
 *   goes and the manuscript the pastor wrote and signed off stays. Both live
 *   on one document, so deleting it to clear the speech would take the work
 *   with it, and keeping it to save the work would hold the speech forever.
 * - Anything else is DELETED.
 *
 * Redaction is once. An already-redacted sermon is KEPT, so a sweep cannot
 * churn the same rows every hour.
 */
export function retentionVerdictFor(
  sermon: RetainableSermon,
  now: Date = new Date(),
): RetentionVerdict {
  if (!sermon.retainUntil) return "keep";
  if (sermon.retainUntil.getTime() > now.getTime()) return "keep";
  if (sermon.redactedAt) return "keep";
  if (sermon.approvedAt) return "redact";
  return "delete";
}

/**
 * Act on every sermon whose retention date has passed.
 *
 * Registered hourly. Idempotent and safe on two instances: each write is
 * conditional on the state it expects, so the loser of a race changes nothing
 * rather than acting twice. Returns how many sermons it acted on.
 *
 * An hour's resolution is right for a rule measured in days — a sermon kept
 * forty minutes past its ninetieth day harms nobody — and matches every other
 * job on the scheduler.
 */
export async function sweepExpiredSermons(now: Date = new Date()): Promise<number> {
  const due = await SermonTranscript.find({ retainUntil: { $lte: now } })
    .select("approvedAt redactedAt retainUntil")
    .limit(SWEEP_BATCH)
    .lean();

  let acted = 0;
  for (const sermon of due) {
    const verdict = retentionVerdictFor(sermon as RetainableSermon, now);

    if (verdict === "redact") {
      // `retainUntil` is cleared so this row is never due again, and the
      // filter requires it still set so a second instance cannot re-strip a
      // sermon somebody has since worked on.
      const result = await SermonTranscript.updateOne(
        { _id: sermon._id, retainUntil: { $lte: now }, redactedAt: { $exists: false } },
        {
          $set: { segments: [], redactedAt: now },
          $unset: { retainUntil: "" },
        },
      );
      if (result.modifiedCount) acted += 1;
      continue;
    }

    if (verdict === "delete") {
      // Conditional on still being due, for the same reason.
      const result = await SermonTranscript.deleteOne({
        _id: sermon._id,
        retainUntil: { $lte: now },
        approvedAt: { $exists: false },
      });
      if (result.deletedCount) acted += 1;
    }
  }

  return acted;
}
