import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDB } from '../core/db.js';
import { Account } from '../modules/organization/account.model.js';
import { Organization } from '../modules/organization/organization.model.js';
import { User } from '../modules/auth/auth.model.js';
import { HourTopUp, liveTopUpFilter } from '../modules/organization/hour-topup.model.js';
import { TranscriptionSession, usagePeriod } from '../modules/usage/usage.model.js';
import { hourUsage } from '../modules/organization/account.service.js';
import { storageUsage } from '../modules/usage/storage.service.js';
import { AllowanceGuard, allowanceForOrganization } from '../modules/usage/allowance.service.js';
import { PLANS, TOP_UP_VALID_DAYS, formatUsd, topUpPrice, type PlanId } from '@qworship/shared';

dotenv.config();

/**
 * READ ONLY. Why one church can — or cannot — start hands-free Bible.
 *
 * Writes nothing, anywhere. Built for the "activate listen does nothing"
 * report, which has exactly one server-side cause worth ruling out first:
 * `audio.socket.ts` refuses a church with nothing left, closing the socket
 * with 4402 before a byte reaches Deepgram. From the Live Console that looks
 * like a button that did not work.
 *
 * IT ASKS THE WAY THE SOCKET ASKS. `allowanceForOrganization` and
 * `AllowanceGuard.canStart()` are the real functions off the real path, not a
 * reimplementation — the same reason `diagnose:redirect` calls
 * `capabilitiesForAccount` rather than carrying its own copy of the rule. A
 * diagnostic that re-derives the policy is how you end up confidently
 * reporting that somebody is fine while the product turns them away.
 *
 * WHAT IT CANNOT TELL YOU. A refusal at session start is one cause among
 * several, and the others do not live here: a microphone permission the
 * browser never granted, a socket that cannot reach the server at all, or a
 * Bible version locked by plan (that is `diagnose:redirect` and the feature
 * gates). If this prints MAY START and somebody still cannot listen, the
 * cause is not the allowance and this script has done its job by saying so.
 *
 * Run with: pnpm --filter @qworship/server diagnose:allowance <church name | id | owner email>
 *           pnpm --filter @qworship/server diagnose:allowance --blocked
 *
 * `--blocked` walks every church that has an account and lists the ones that
 * would be refused right now. That is the population behind the reports.
 */

const HOURS = (h: number) => `${h.toFixed(2)} hr`;

/** Churches matching one argument: an id, an owner's email, or a name. */
async function findChurches(term: string): Promise<any[]> {
  if (mongoose.isValidObjectId(term)) {
    const byId = await Organization.findById(term).select('_id name accountId ownerId').lean();
    if (byId) return [byId];
  }
  if (term.includes('@')) {
    const owner = await User.findOne({ email: term.toLowerCase() }).select('_id').lean();
    if (!owner) return [];
    // Churches they OWN, not only ones they are a member of. Four owners in
    // production hold no Membership row to their own church, so a membership
    // lookup would report "no church" for exactly the people most likely to
    // be the subject of a support ticket.
    return Organization.find({ ownerId: owner._id }).select('_id name accountId ownerId').lean();
  }
  // Case-insensitive exact name, then a contains, so a half-remembered name
  // from a ticket still lands.
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = await Organization.find({ name: new RegExp(`^${escaped}$`, 'i') })
    .select('_id name accountId ownerId').lean();
  if (exact.length) return exact;
  return Organization.find({ name: new RegExp(escaped, 'i') })
    .select('_id name accountId ownerId').limit(10).lean();
}

async function diagnose(church: any): Promise<void> {
  const line = (k: string, v: unknown) => console.log(`  ${k.padEnd(24)} ${String(v)}`);
  console.log(`\n────────────────────────────────────────────────────────`);
  console.log(`CHURCH  ${church.name}  (${church._id})`);

  const owner: any = church.ownerId
    ? await User.findById(church.ownerId).select('email').lean()
    : null;
  line('owner', owner?.email ?? '— (no ownerId)');

  // The socket reaches the allowance through the church's accountId and
  // nothing else, so an unplaced church is reported as the socket sees it.
  if (!church.accountId) {
    console.log('\n  NO ACCOUNT. `allowanceForOrganization` returns null for this church,');
    console.log('    and the socket treats null as DO NOT ENFORCE — it starts the session');
    console.log('    unmetered rather than refusing it. So the allowance is not what is');
    console.log('    stopping anybody here. See `backfill:church-accounts`.');
    return;
  }

  const account: any = await Account.findById(church.accountId).lean();
  if (!account) {
    console.log(`\n  ACCOUNT ${church.accountId} IS MISSING. Same outcome as above: the`);
    console.log('    allowance lookup fails, so the socket does not enforce.');
    return;
  }

  const plan = PLANS[account.planId as PlanId] ?? PLANS.free;
  line('account', String(account._id));
  line('plan', `${plan.name} (${account.planId})`);
  line('status', account.status);
  line('trialStartedAt', account.trialStartedAt ? new Date(account.trialStartedAt).toISOString() : '— (never trialed)');
  // Printed because it, not trialStartedAt, is what `isTrialing` tests — and
  // a trial carrying legacy days or an old extend press can sit far past
  // thirty days from its start.
  line('trialEndsAt', account.trialEndsAt
    ? `${new Date(account.trialEndsAt).toISOString()}  (${new Date(account.trialEndsAt) > new Date() ? 'still running' : 'LAPSED — awaiting the hourly sweep'})`
    : '— (none set)');

  // --- The real lookup, off the real path. ---
  const allowance = await allowanceForOrganization(church._id);
  if (!allowance) {
    console.log('\n  ALLOWANCE LOOKUP RETURNED NULL despite an account above. The socket');
    console.log('    does not enforce in this state. Worth understanding, because it is');
    console.log('    unmetered streaming, but it is not a refusal.');
    return;
  }

  const guard = new AllowanceGuard(allowance);
  const period = usagePeriod();

  // Asked, not inferred. `hourUsage` is what decides whether this church is
  // counted over its trial window or over the calendar month, and the rule is
  // narrower than it looks: `isTrialing` wants `status === "trialing"` AND a
  // `trialEndsAt` still in the future, so an account whose status was never
  // swept off "trialing" is counted MONTHLY regardless. An earlier draft of
  // this script guessed the label from `status` alone and printed "trial
  // window" for an account the product was counting by the month — the exact
  // failure its own header warns about.
  const usage = await hourUsage(account, church._id);

  console.log('');
  line('counted over', usage.period === 'trial'
    ? 'the trial window — one budget for the whole run, never resets'
    : `${usage.period} (calendar month, resets on the 1st)`);
  line('included hours', HOURS(usage.includedHours));
  line('bought hours (live)', HOURS(usage.purchasedHours));
  line('allowance (incl. top-ups)', HOURS(allowance.allowanceHours));
  line('used', `${HOURS(allowance.usedHours)}  (${allowance.usedSeconds.toFixed(1)}s exact)`);
  line('remaining', HOURS(allowance.remainingHours));
  line('percent used', `${allowance.percentUsed}%`);

  // Enforcement compares usedSeconds, never the rounded usedHours — the
  // rounded figure cut a church off ~3.6 seconds early. Printed both ways so
  // a borderline case is legible rather than a coin flip.
  const exhausted = !guard.canStart();
  console.log('');
  console.log(`  VERDICT: ${exhausted ? 'REFUSED AT SESSION START' : 'MAY START'}`);
  if (exhausted) {
    console.log('    `canStart()` is false, so `audio.socket.ts` sends `allowance_blocked`');
    console.log('    and closes the socket with 4402 before any audio is forwarded. In the');
    console.log('    Live Console this presents as a listen button that does nothing.');
    console.log(`    A session ALREADY RUNNING is not cut here — it gets its grace window.`);
    const needed = Math.max(1, Math.ceil(allowance.usedSeconds / 3600 - allowance.allowanceHours + 1));
    console.log(`    To clear it: a top-up for this church. ${needed} hr is ${formatUsd(topUpPrice(needed))},`);
    console.log(`    valid ${TOP_UP_VALID_DAYS} days from payment.`);
    if (usage.period === 'trial') {
      // Deliberately not "or wait for the month": a trial's hours are one
      // budget for the whole run, counted from trialStartedAt, so nothing
      // resets while the trial lasts. Waiting clears this only when the trial
      // ENDS and the account settles onto free's monthly allowance.
      console.log('    Waiting will NOT clear it. This church is counted over its trial');
      console.log('    window, which does not reset — it clears when the trial ends and');
      console.log("    the account settles onto free's monthly allowance.");
    } else {
      console.log(`    Or it clears when ${usage.period} rolls over.`);
    }
  } else {
    console.log('    The allowance is not refusing this church. If somebody here still');
    console.log('    cannot listen, look at microphone permission, the socket connection,');
    console.log('    or a plan-locked Bible version — not at hours.');
  }

  // --- Where the hours went, so a surprising figure can be checked. ---
  const show = (label: string, rows: any[]) => {
    if (!rows.length) return;
    console.log(`\n  ${label}`);
    for (const s of rows) {
      const mins = (s.billableSeconds / 60).toFixed(1);
      console.log(`    ${new Date(s.startedAt).toISOString().slice(0, 16).replace('T', ' ')}  ${String(mins).padStart(7)} min${s.endedAt ? '' : '  (no endedAt — still open or crashed)'}`);
    }
  };
  const sessions = await TranscriptionSession.find({ organizationId: church._id })
    .sort({ startedAt: -1 }).limit(5)
    .select('startedAt endedAt billableSeconds').lean();
  if (sessions.length) {
    show('LAST SESSIONS', sessions);
    // The latest sessions are often the empty retries of somebody being
    // refused, which reads as a contradiction next to a spent allowance. The
    // hours that actually spent it are further down the list.
    const heaviest = await TranscriptionSession.find({
      organizationId: church._id, billableSeconds: { $gt: 0 },
    }).sort({ billableSeconds: -1 }).limit(5)
      .select('startedAt endedAt billableSeconds').lean();
    const latest = new Set(sessions.map((s: any) => String(s._id)));
    if (heaviest.some((s: any) => !latest.has(String(s._id)))) {
      show('HEAVIEST SESSIONS (where the hours went)', heaviest);
    }
  } else {
    console.log('\n  NO SESSIONS EVER RECORDED for this church.');
    if (exhausted) {
      console.log('    Refused with nothing recorded means the allowance itself is zero or');
      console.log('    the usage sits on ANOTHER church. Check which church the socket');
      console.log('    resolves (usage/voice-church.ts) before buying hours for this one.');
    }
  }

  // --- Top-ups, live and dead, since a bought-hours dispute lands here. ---
  const topUps = await HourTopUp.find({ organizationId: church._id })
    .sort({ createdAt: -1 }).limit(8)
    .select('hours status period expiresAt createdAt').lean();
  if (topUps.length) {
    const live = await HourTopUp.find({ organizationId: church._id, ...liveTopUpFilter(period) })
      .select('hours').lean();
    const liveHours = live.reduce((n, t: any) => n + t.hours, 0);
    console.log(`\n  TOP-UPS  (${HOURS(liveHours)} currently counting toward the allowance above)`);
    for (const t of topUps as any[]) {
      const expiry = t.expiresAt
        ? new Date(t.expiresAt).toISOString().slice(0, 10)
        : `period ${t.period} (pre-expiresAt row, old month rule)`;
      console.log(`    ${String(t.hours).padStart(3)} hr  ${t.status.padEnd(9)} expires ${expiry}`);
    }
  }

  // --- Storage, the other allowance a church runs into. ---
  const storage = await storageUsage(church._id, plan.includedStorageGb);
  console.log('');
  line('storage', `${storage.usedGb} / ${storage.limitGb} GB  (${storage.percentUsed}%)`);
  if (storage.percentUsed >= 100) {
    console.log('    AT OR OVER the storage limit: further uploads answer 402');
    console.log('    STORAGE_LIMIT_REACHED. Existing media is untouched and still serves.');
  }
}

async function run(): Promise<void> {
  await connectDB();
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const blockedMode = process.argv.includes('--blocked');

  if (blockedMode) {
    const churches = await Organization.find({ accountId: { $ne: null } })
      .select('_id name accountId').lean();
    console.log(`\nChecking ${churches.length} placed church(es). Nothing below writes anything.\n`);
    const blocked: string[] = [];
    let stuckCount = 0;
    for (const church of churches) {
      const allowance = await allowanceForOrganization(church._id as any);
      // Null means the socket would not enforce, which is not a refusal.
      if (!allowance) continue;
      if (!new AllowanceGuard(allowance).canStart()) {
        // Which basis a church is counted on decides whether this clears by
        // itself. A calendar month resets on the 1st; a trial window does
        // not reset at all while the trial lasts, so those churches stay
        // refused until the trial ends or somebody buys hours. Same symptom,
        // different remedy, so the list says which.
        const account: any = await Account.findById((church as any).accountId).lean();
        const basis = account ? (await hourUsage(account, church._id as any)).period : '?';
        const stuck = basis === 'trial';
        blocked.push(
          `  ${allowance.churchName.padEnd(34).slice(0, 34)} ${HOURS(allowance.usedHours).padStart(10)} of ${HOURS(allowance.allowanceHours)}  ${(stuck ? 'TRIAL WINDOW' : basis).padEnd(13)} ${church._id}`,
        );
        if (stuck) stuckCount += 1;
      }
    }
    if (!blocked.length) {
      console.log('No church would be refused at session start right now.');
    } else {
      console.log(`${blocked.length} church(es) would be REFUSED at session start:\n`);
      console.log(`  ${'CHURCH'.padEnd(34)} ${'USED'.padStart(10)} of ALLOWED  COUNTED OVER  ID`);
      blocked.forEach((l) => console.log(l));
      if (stuckCount) {
        console.log(`\n  ${stuckCount} of these are counted over a TRIAL WINDOW, which does not reset.`);
        console.log('  Those do not clear on the 1st — only a top-up, or the trial ending and');
        console.log("  the account settling onto free's monthly allowance, releases them.");
      }
      console.log('\nRun this script with a church id for the detail on any one of them.');
    }
    console.log('\n');
    process.exit(0);
  }

  if (!args.length) {
    console.log('Pass a church name, a church id, or an owner email — or --blocked for every church currently refused.');
    process.exit(1);
  }

  const seen = new Set<string>();
  const churches: any[] = [];
  for (const term of args) {
    const found = await findChurches(term);
    if (!found.length) console.log(`\nNothing matched "${term}".`);
    for (const c of found) {
      if (seen.has(String(c._id))) continue;
      seen.add(String(c._id));
      churches.push(c);
    }
  }

  if (!churches.length) process.exit(1);
  console.log(`\n${churches.length} church(es) to look at. Nothing below writes anything.`);
  for (const church of churches) await diagnose(church);
  console.log('\n');
  process.exit(0);
}

run().catch((e) => { console.error(e); process.exit(1); });
