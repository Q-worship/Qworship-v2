import dotenv from "dotenv";
import { connectDB } from "../core/db.js";
import { SermonTranscript, RETENTION_DAYS } from "../modules/sermons/sermon.model.js";
import { Organization } from "../modules/organization/organization.model.js";
import { Membership } from "../modules/organization/membership.model.js";

dotenv.config();

/**
 * Give sermons captured before retention existed an expiry, and a church.
 *
 * Two columns, one pass, because both are the same omission: capture was
 * built for manuscripts and never for an archive. Every sermon Q-worship has
 * recorded since October is held forever and attributed to a user rather than
 * to a church.
 *
 * READ THIS BEFORE APPLYING. Stamping `retainUntil` is a DELETION. The TTL
 * monitor removes a document within about a minute of the date passing, so a
 * sermon that ended more than ninety days ago is gone almost immediately
 * after it is stamped — including one whose manuscript a pastor approved.
 * That is why nothing is stamped sooner than `--grace-days` from the run (30
 * by default): a church about to lose a sermon gets a month to export it.
 *
 * The dry run separates the two, because they are different decisions:
 * "deleted immediately" is already past its ninety days and only the grace
 * window is holding it, while "expiring within the grace" is simply due soon
 * and is being rounded out to the floor. A run where the first is zero takes
 * nothing away from anybody on the day it is applied — which is an argument
 * for applying it EARLY, since the figure only grows.
 *
 * ATTRIBUTION IS NOT GUESSED. A sermon's church is set only when the
 * recording's user leads to exactly ONE church — a single owned church, or
 * failing that a single membership. A user with several churches is left
 * unattributed and counted, because a sermon placed in the wrong church is
 * worse than one placed in none: it would be read as that church's, counted
 * in its reporting, and deleted along with it.
 *
 * Dry run (the default):  pnpm --filter @qworship/server backfill:sermon-retention
 * Apply:                  pnpm --filter @qworship/server backfill:sermon-retention --apply
 * Longer grace:           ... --apply --grace-days 60
 */

const DAY = 24 * 60 * 60 * 1000;

const flag = (name: string) => process.argv.includes(`--${name}`);
const numberFlag = (name: string, fallback: number) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return fallback;
  const value = Number(process.argv[at + 1]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

async function run() {
  await connectDB();
  const apply = flag("apply");
  const graceDays = numberFlag("grace-days", 30);
  const now = Date.now();
  const floor = new Date(now + graceDays * DAY);

  console.log(`\n${apply ? "APPLYING" : "DRY RUN"} — retention ${RETENTION_DAYS} days, grace ${graceDays} days.`);
  console.log(`Nothing will be stamped earlier than ${floor.toISOString().slice(0, 10)}.\n`);

  const rows = await SermonTranscript.find({
    $or: [
      { retainUntil: { $exists: false } },
      { organizationId: null },
      { organizationId: { $exists: false } },
    ],
  })
    .select("userId organizationId endedAt createdAt approvedAt wordCount manuscriptStatus")
    .lean();

  console.log(`${rows.length} sermons need stamping, attributing, or both.\n`);
  if (rows.length === 0) return;

  // One lookup per user, not per sermon: a church records many sermons.
  const churchOf = new Map<string, string | null>();
  const resolveChurch = async (userId: string): Promise<string | null> => {
    if (churchOf.has(userId)) return churchOf.get(userId)!;
    let resolved: string | null = null;
    const owned = await Organization.find({ ownerId: userId }).select("_id").lean();
    if (owned.length === 1) resolved = String(owned[0]._id);
    else if (owned.length === 0) {
      const memberships = await Membership.find({ userId }).select("organizationId").lean();
      if (memberships.length === 1) resolved = String(memberships[0].organizationId);
    }
    churchOf.set(userId, resolved);
    return resolved;
  };

  let stamped = 0;
  let attributed = 0;
  let ambiguous = 0;
  /** Natural expiry is already behind us: stamping deletes these at once. */
  let immediate = 0;
  /** Natural expiry falls inside the grace window, so it is pushed to `floor`. */
  let heldByGrace = 0;
  /** Of the two above together, how many carry a manuscript a pastor approved. */
  let approvedAffected = 0;
  /** The soonest anything is actually deleted, so the date can be printed. */
  let earliest: Date | null = null;

  for (const row of rows) {
    const update: Record<string, unknown> = {};

    if (!row.retainUntil) {
      const from = row.endedAt ?? row.createdAt ?? new Date();
      const natural = new Date(new Date(from).getTime() + RETENTION_DAYS * DAY);
      const retainUntil = natural < floor ? floor : natural;
      if (natural.getTime() < now) immediate += 1;
      if (natural < floor) {
        heldByGrace += 1;
        if (row.approvedAt) approvedAffected += 1;
      }
      if (!earliest || retainUntil < earliest) earliest = retainUntil;
      update.retainUntil = retainUntil;
      stamped += 1;
    }

    if (!row.organizationId) {
      const organizationId = await resolveChurch(String(row.userId));
      if (organizationId) {
        update.organizationId = organizationId;
        attributed += 1;
      } else {
        ambiguous += 1;
      }
    }

    if (apply && Object.keys(update).length) {
      await SermonTranscript.updateOne({ _id: row._id }, { $set: update });
    }
  }

  console.log(`  stamped with an expiry        ${stamped}`);
  console.log(
    `    deleted immediately         ${immediate}` +
      (immediate
        ? "   <-- PAST ITS 90 DAYS ALREADY; the grace window is the only thing holding it"
        : "   (nothing is older than the retention period yet)"),
  );
  console.log(
    `    expiring within the grace   ${heldByGrace}` +
      (heldByGrace ? ` — natural expiry pushed out to ${floor.toISOString().slice(0, 10)}` : ""),
  );
  console.log(`    of those, approved          ${approvedAffected}${approvedAffected ? "   <-- an approved manuscript is deleted on that date" : ""}`);
  if (earliest) console.log(`    first deletion              ${(earliest as Date).toISOString().slice(0, 10)}`);
  console.log(`  given a church                ${attributed}`);
  console.log(`  left unattributed             ${ambiguous} — the user leads to no single church`);
  console.log(
    apply
      ? "\nApplied.\n"
      : "\nNothing was written. Re-run with --apply once the numbers above are what you expect.\n",
  );
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
