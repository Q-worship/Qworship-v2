import dotenv from "dotenv";
import mongoose from "mongoose";
import { connectDB } from "../core/db.js";
import { Account } from "../modules/organization/account.model.js";
import { Organization } from "../modules/organization/organization.model.js";
import { User } from "../modules/auth/auth.model.js";
import { TranscriptionSession } from "../modules/usage/usage.model.js";
import { isTrialing } from "../modules/organization/account.model.js";
import { AllowanceGuard, allowanceForOrganization } from "../modules/usage/allowance.service.js";
import { TRIAL_HOURS } from "@qworship/shared";

dotenv.config();

/**
 * READ ONLY. Who was charged for hours recorded before they had an allowance.
 *
 * The defect: an account migrated from the legacy user flags inherits the
 * owner's old `trialStartDate` as its `trialStartedAt` (`trialGrantFor`), and
 * a trial's hours are summed from that date rather than per calendar month.
 * Where the inherited date predates the account itself, every session in
 * between counts against a two-hour budget — so a church that had used the
 * product for months arrived at the billing system already exhausted, having
 * done nothing since.
 *
 * `trialUsageWindow` now clamps the window to the account's `createdAt`, so
 * this script's job is to say WHO that changed things for and BY HOW MUCH —
 * the numbers somebody should be looking at before deciding whether any data
 * also needs clearing.
 *
 * Writes nothing. No flag makes it write.
 *
 *   pnpm --filter @qworship/server audit:prebilling-hours
 */

const HOURS = (seconds: number) => `${(seconds / 3600).toFixed(2)} hr`;

interface Affected {
  church: string;
  owner: string;
  accountCreated: Date;
  trialStartedAt: Date;
  /** Seconds recorded between the inherited date and the account existing. */
  prebillingSeconds: number;
  /** Seconds since the account existed — what they are now measured on. */
  countedSeconds: number;
  /**
   * Whether the trial is still running.
   *
   * A lapsed trial is no longer measured this way at all — it settled onto
   * free and reads the calendar month like everybody else — so the clamp
   * changes nothing for it TODAY. It is still listed, because it answers a
   * different and fair question: who was turned away while this was broken.
   */
  stillTrialing: boolean;
  /**
   * Whether the product would refuse this church RIGHT NOW.
   *
   * Asked the way the socket asks — `allowanceForOrganization` and
   * `AllowanceGuard.canStart()`, the real functions off the real path —
   * rather than recomputed here. An earlier version of this script did its
   * own arithmetic with the trial rule, which quietly lied about every
   * lapsed trial: those settled onto free and are measured per calendar
   * month, so applying the trial rule to them reported refusals that were
   * not happening.
   */
  refusedNow: boolean;
  /** What that verdict is measured over: a calendar month, or the trial. */
  countedOver: string;
  /** Hours used and allowed, as the allowance itself reports them. */
  nowUsed: number;
  nowAllowed: number;
}

async function main() {
  await connectDB();

  /*
    Every account carrying a trial start date, not only the ones still
    running.

    A first pass looked at live trials alone and found a single church, which
    undersells it: the defect only bites WHILE a trial is running, so anyone
    whose trial has since lapsed has stopped being affected without ever
    having been fixed. They were still locked out at the time, and they are
    the population worth apologising to.
  */
  const accounts = await Account.find({ trialStartedAt: { $exists: true } }).lean();
  const trialing = accounts.filter((account) => isTrialing(account as never));

  // The back-dated population, before usage is considered at all: accounts
  // whose trial claims to predate the account holding it.
  const backdated = accounts.filter((account) => {
    const created = (account as { createdAt?: Date }).createdAt;
    return created && account.trialStartedAt && new Date(created) > new Date(account.trialStartedAt);
  });

  console.log(`accounts with a trial start date: ${accounts.length}`);
  console.log(`of those, still trialing:         ${trialing.length}`);
  console.log(`of those, BACK-DATED             : ${backdated.length}  (trial start predates the account)\n`);

  const affected: Affected[] = [];
  let unaffected = 0;

  for (const account of accounts) {
    const created = (account as { createdAt?: Date }).createdAt;
    const started = account.trialStartedAt ? new Date(account.trialStartedAt) : null;
    if (!created || !started) continue;

    // The only interesting case: the trial claims to have begun before the
    // account that holds it existed.
    if (new Date(created) <= started) {
      unaffected += 1;
      continue;
    }

    const churches = await Organization.find({ accountId: account._id })
      .select("_id name")
      .lean();
    const owner = await User.findById(account.ownerId).select("email").lean();

    for (const church of churches) {
      const [before, after] = await Promise.all([
        TranscriptionSession.aggregate([
          {
            $match: {
              organizationId: church._id,
              startedAt: { $gte: started, $lt: new Date(created) },
            },
          },
          { $group: { _id: null, seconds: { $sum: "$billableSeconds" } } },
        ]),
        TranscriptionSession.aggregate([
          { $match: { organizationId: church._id, startedAt: { $gte: new Date(created) } } },
          { $group: { _id: null, seconds: { $sum: "$billableSeconds" } } },
        ]),
      ]);

      const prebillingSeconds = before[0]?.seconds || 0;
      if (!prebillingSeconds) continue;

      const live = await allowanceForOrganization(church._id as never);
      affected.push({
        church: church.name,
        owner: owner?.email || "(no owner)",
        accountCreated: new Date(created),
        trialStartedAt: started,
        prebillingSeconds,
        countedSeconds: after[0]?.seconds || 0,
        stillTrialing: isTrialing(account as never),
        refusedNow: live ? !new AllowanceGuard(live).canStart() : false,
        countedOver: live ? (live.period === "trial" ? "TRIAL WINDOW" : live.period) : "unresolved",
        nowUsed: live ? live.usedHours : 0,
        nowAllowed: live ? live.allowanceHours : 0,
      });
    }
  }

  if (!affected.length) {
    console.log("No church is being charged for hours recorded before its account existed.");
    await mongoose.connection.close();
    return;
  }

  console.log(`CHURCHES AFFECTED: ${affected.length}\n`);
  affected.sort((a, b) => b.prebillingSeconds - a.prebillingSeconds);

  for (const row of affected) {
    const was = row.prebillingSeconds + row.countedSeconds;
    const tag = row.stillTrialing ? "TRIALING NOW" : "trial has lapsed — on free now";
    // What the product did before the clamp, against what it does now. The
    // second number is the one that decides whether they can press listen.
    const blockedBefore = was / 3600 >= TRIAL_HOURS;
    console.log(`${row.church}  (${row.owner})  [${tag}]`);
    console.log(`  trial start on record : ${row.trialStartedAt.toISOString().slice(0, 10)}`);
    console.log(`  account created       : ${row.accountCreated.toISOString().slice(0, 10)}`);
    console.log(`  recorded before that  : ${HOURS(row.prebillingSeconds)}   <- was counted, now is not`);
    console.log(`  recorded since        : ${HOURS(row.countedSeconds)}`);
    console.log(
      `  refused at listen     : ${blockedBefore ? "YES" : "no"} before  ->  ` +
      `${row.refusedNow ? "STILL REFUSED" : "no"} now ` +
      `(${row.nowUsed.toFixed(2)} of ${row.nowAllowed.toFixed(2)} hr over ${row.countedOver})`,
    );
    console.log("");
  }

  // Only a live trial is measured this way, so only a live trial can still
  // be refused by it.
  const stillBlocked = affected.filter((row) => row.refusedNow);
  const freed = affected.filter(
    (row) =>
      (row.prebillingSeconds + row.countedSeconds) / 3600 >= TRIAL_HOURS &&
      !row.refusedNow,
  );
  const historic = affected.filter(
    (row) =>
      !row.stillTrialing &&
      (row.prebillingSeconds + row.countedSeconds) / 3600 >= TRIAL_HOURS,
  );

  console.log("─".repeat(60));
  console.log(`unblocked by the clamp alone     : ${freed.length}`);
  console.log(`still out of hours after it      : ${stillBlocked.length}`);
  console.log(`were refused while trialing, now lapsed : ${historic.length}`);
  for (const row of stillBlocked) {
    console.log(
      `  STILL REFUSED: ${row.church} — ${row.nowUsed.toFixed(2)} of ` +
      `${row.nowAllowed.toFixed(2)} hr over ${row.countedOver}` +
      (row.countedOver === "TRIAL WINDOW" ? "" : " (clears when the month rolls over)"),
    );
  }
  console.log(
    `total hours no longer charged    : ${HOURS(
      affected.reduce((sum, row) => sum + row.prebillingSeconds, 0),
    )}`,
  );
  if (stillBlocked.length) {
    console.log(
      "\nThe ones still out spent those hours SINCE their account existed — for a\n" +
      "lapsed trial that means this calendar month, on free's own allowance. That\n" +
      "is the plan working, not the defect: clearing their sessions would be\n" +
      "handing out hours, not correcting a mistake.",
    );
  }

  await mongoose.connection.close();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await mongoose.connection.close();
  } catch {}
  process.exit(1);
});
