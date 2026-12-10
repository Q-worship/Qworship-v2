import dotenv from 'dotenv';
import fs from 'node:fs';
import { connectDB } from '../core/db.js';
import { User } from '../modules/auth/auth.model.js';
import { Organization } from '../modules/organization/organization.model.js';
import { Account } from '../modules/organization/account.model.js';
import { pickOwnersAccount } from '../modules/organization/account.service.js';
import { judgeOwner, type PlacementOutcome } from '../modules/billing/legacy-paid.rules.js';
import { planChangePatch } from '../modules/billing/admin-account.rules.js';

dotenv.config();

/**
 * Put owners who PAID UNDER THE OLD SYSTEM on the Standard plan.
 *
 * Plans used to live on the User. Accounts were added later, and every account made for an
 * existing church was created FREE: the owner's old flags were read for their trial, never for
 * their plan. So somebody who pays gets 2 hands-free hours a month and the free feature set.
 * The judgement of who counts is in `legacy-paid.rules.ts`; read its header, because
 * `trialStatus: "converted"` is deliberately NOT treated as proof of payment (it stays set
 * after a plan ends, so it is on everybody who ever subscribed).
 *
 * Standard is GRANTED, not bought: nobody is billed, nothing is created in Stripe, and
 * `monthlyPrice` is 0. It is the same grant the admin "Change plan" dialog makes, from the same
 * code. A church paying through a live Stripe subscription is never touched.
 *
 * THREE OUTCOMES, and only one is applied without being asked for by name:
 *   place   clear evidence, nothing against it
 *   review  evidence, but something points the other way (a Stripe customer with no live
 *           subscription, a running trial, only a church flag). Read each one.
 *   skip    not placed, with the reason
 *
 * DRY RUN is the default and changes nothing. READ IT: it is the only safety gate.
 *
 *   Dry run:            pnpm --filter @qworship/server place:paying-owners
 *   Dry run + CSV:      pnpm --filter @qworship/server place:paying-owners --csv=placement.csv
 *   Place all "place":  pnpm --filter @qworship/server place:paying-owners --apply --all-clear
 *   Place chosen ones:  pnpm --filter @qworship/server place:paying-owners --apply --accounts=ID,ID
 *                       (or --accounts-file=ids.txt, one account id per line; this is how a
 *                       "review" owner is placed once somebody has looked at them)
 *   Undo:               pnpm --filter @qworship/server place:paying-owners --rollback=FILE
 *
 * `--apply` refuses to run without `--all-clear` or `--accounts`, so a bare `--apply` cannot
 * place everybody. Every apply first writes a rollback file holding each account's previous
 * plan, and prints it, because a container's disk may not survive the session: copy it out.
 * Running it twice is harmless: an account already on Standard is skipped.
 *
 * Owners with NO account yet are reported and left: an account is created (free) when they
 * next open billing, so run this again afterwards.
 */

const ROLLBACK_FIELDS = ['planId', 'status', 'slots', 'hoursPerChurch', 'monthlyPrice'] as const;

interface Row {
  outcome: PlacementOutcome;
  ownerId: string;
  email: string;
  churches: number;
  accountIds: string[];
  accountStatus: string;
  flags: string;
  reasons: string[];
}

const argValue = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

async function gather(): Promise<{ rows: Row[]; byAccount: Map<string, any>; churchCountByOwner: Map<string, number> }> {
  // Everybody with a current paid flag, on the user or on a church they own
  const flaggedUsers: any[] = await User.find({ subscriptionStatus: 'active' })
    .select('_id email firstName lastName subscriptionStatus trialStatus accountType')
    .lean();
  const flaggedChurches: any[] = await Organization.find({
    subscriptionStatus: 'active',
    subscriptionType: { $ne: 'free' },
  })
    .select('ownerId')
    .lean();

  const ownerIds = [
    ...new Set([
      ...flaggedUsers.map((u) => String(u._id)),
      ...flaggedChurches.map((c) => c.ownerId && String(c.ownerId)).filter(Boolean),
    ]),
  ];

  const users: any[] = await User.find({ _id: { $in: ownerIds } })
    .select('_id email firstName lastName subscriptionStatus trialStatus accountType')
    .lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  const churches: any[] = await Organization.find({ ownerId: { $in: ownerIds } })
    .select('_id name ownerId accountId subscriptionStatus subscriptionType')
    .lean();
  const churchesByOwner = new Map<string, any[]>();
  churches.forEach((c) => {
    const key = String(c.ownerId);
    churchesByOwner.set(key, [...(churchesByOwner.get(key) ?? []), c]);
  });

  const referenced = churches.map((c) => c.accountId).filter(Boolean);
  const accounts: any[] = await Account.find({
    $or: [{ ownerId: { $in: ownerIds } }, { _id: { $in: referenced } }],
  })
    .sort({ createdAt: 1 })
    .lean();
  const byAccount = new Map(accounts.map((a) => [String(a._id), a]));

  const rows: Row[] = [];
  const churchCountByOwner = new Map<string, number>();
  for (const ownerId of ownerIds) {
    const owner = userById.get(ownerId) ?? null;
    const owned = churchesByOwner.get(ownerId) ?? [];
    churchCountByOwner.set(ownerId, owned.length);

    // The accounts this owner's churches are billed on, plus any they own
    const ids = new Set<string>(
      [...owned.map((c) => c.accountId).filter(Boolean).map(String)],
    );
    accounts.filter((a) => String(a.ownerId) === ownerId).forEach((a) => ids.add(String(a._id)));
    const theirs = [...ids].map((id) => byAccount.get(id)).filter(Boolean);

    const verdict = judgeOwner({ owner, churches: owned, accounts: theirs });

    // Where the grant goes: the account their churches use, and the one a new church would
    // join, so a duplicate account cannot be left holding the church on the free plan
    const live = theirs.filter((a) => a.status !== 'cancelled');
    const targets = new Set<string>();
    live.forEach((a) => {
      if (owned.some((c) => String(c.accountId) === String(a._id))) targets.add(String(a._id));
    });
    const picked: any = pickOwnersAccount(live);
    if (picked) targets.add(String(picked._id));

    rows.push({
      outcome: verdict.outcome,
      ownerId,
      email: owner?.email ?? '(user not found)',
      churches: owned.length,
      accountIds: [...targets],
      accountStatus: live.map((a) => `${a.planId}/${a.status}`).join(', ') || '-',
      flags: `user:${owner?.subscriptionStatus ?? '-'}/${owner?.trialStatus ?? '-'}/${owner?.accountType ?? '-'}`,
      reasons: verdict.reasons,
    });
  }
  return { rows, byAccount, churchCountByOwner };
}

async function rollback(file: string) {
  const records: any[] = JSON.parse(fs.readFileSync(file, 'utf8')).accounts ?? [];
  console.log(`\nRolling back ${records.length} account(s) from ${file}\n`);
  let restored = 0;
  for (const record of records) {
    // Only an account still on the placed Standard with no live subscription: if Stripe or an
    // admin has changed it since, that change wins and this leaves it alone
    const result = await Account.updateOne(
      {
        _id: record.accountId,
        planId: 'standard',
        $or: [{ stripeSubscriptionId: { $exists: false } }, { stripeSubscriptionId: null }],
      },
      { $set: record.previous },
    );
    const ok = result.modifiedCount === 1;
    if (ok) restored += 1;
    console.log(`  ${ok ? 'OK  ' : 'SKIP'} ${record.accountId}${ok ? '' : ' (changed since, or not on Standard: left as found)'}`);
  }
  console.log(`\nRestored ${restored} of ${records.length}.\n`);
}

async function run() {
  const apply = process.argv.includes('--apply');
  const allClear = process.argv.includes('--all-clear');
  const chosen = new Set<string>([
    ...(argValue('accounts')?.split(',').map((s) => s.trim()).filter(Boolean) ?? []),
    ...(argValue('accounts-file')
      ? fs.readFileSync(argValue('accounts-file') as string, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : []),
  ]);

  // Refused BEFORE connecting to anything
  if (apply && !allClear && chosen.size === 0) {
    console.error('\n--apply needs --all-clear (every "place" owner) or --accounts / --accounts-file (the ones you name).');
    console.error('A bare --apply is refused so it cannot place everybody by accident.\n');
    process.exit(1);
  }

  await connectDB();

  const rollbackFile = argValue('rollback');
  if (rollbackFile) return rollback(rollbackFile);

  const { rows, byAccount, churchCountByOwner } = await gather();
  const count = (o: PlacementOutcome) => rows.filter((r) => r.outcome === o).length;

  console.log(`\n${rows.length} owner(s) carry a current paid flag.`);
  console.log(`  place  : ${count('place')}   (clear evidence)`);
  console.log(`  review : ${count('review')}   (evidence, but read each one)`);
  console.log(`  skip   : ${count('skip')}   (already Standard, no account yet, plan ended, ...)\n`);

  for (const outcome of ['place', 'review'] as PlacementOutcome[]) {
    const list = rows.filter((r) => r.outcome === outcome);
    if (list.length === 0) continue;
    console.log(`--- ${outcome.toUpperCase()} (${list.length}) ---`);
    for (const row of list) {
      console.log(`${row.email}  churches:${row.churches}  accounts:${row.accountIds.join(',') || '-'}  [${row.accountStatus}]  ${row.flags}`);
      row.reasons.forEach((reason) => console.log(`    ${reason}`));
    }
    console.log('');
  }

  const skipped = rows.filter((r) => r.outcome === 'skip');
  const tally = new Map<string, number>();
  skipped.forEach((r) => tally.set(r.reasons[0], (tally.get(r.reasons[0]) ?? 0) + 1));
  if (tally.size > 0) {
    console.log('--- SKIPPED, by reason ---');
    [...tally.entries()].forEach(([reason, n]) => console.log(`  ${n}  ${reason}`));
    console.log('');
  }

  const csvFile = argValue('csv');
  if (csvFile) {
    const header = ['outcome', 'email', 'churches', 'accountIds', 'accountStatus', 'flags', 'reasons'];
    const lines = rows.map((r) =>
      [r.outcome, r.email, r.churches, r.accountIds.join(' '), r.accountStatus, r.flags, r.reasons.join(' | ')].map(csvCell).join(','),
    );
    fs.writeFileSync(csvFile, [header.join(','), ...lines].join('\n'));
    console.log(`CSV written to ${csvFile}\n`);
  }

  if (!apply) {
    console.log('Dry run: nothing changed. Read the lists above, then re-run with --apply and --all-clear or --accounts=...\n');
    process.exit(0);
  }

  // Who to place: every "place" owner with --all-clear, plus any account named on purpose
  const targets = new Map<string, Row>();
  for (const row of rows) {
    if (row.outcome === 'skip') continue;
    for (const accountId of row.accountIds) {
      const named = chosen.has(accountId);
      if (named || (allClear && row.outcome === 'place')) targets.set(accountId, row);
    }
  }
  const unknown = [...chosen].filter((id) => ![...targets.keys()].includes(id));
  if (unknown.length > 0) {
    console.log(`Not placed, because they are not in the "place" or "review" lists: ${unknown.join(', ')}\n`);
  }
  if (targets.size === 0) {
    console.log('Nothing to place.\n');
    process.exit(0);
  }

  // Work out every change first, and write the rollback file BEFORE the first write
  const plan: { accountId: string; previous: any; set: any; email: string }[] = [];
  for (const [accountId, row] of targets) {
    const account = byAccount.get(accountId);
    if (!account) continue;
    // Keep every church they own inside the slots, so the grant cannot leave them over capacity
    const slots = Math.max(account.slots ?? 1, churchCountByOwner.get(row.ownerId) ?? 1);
    const outcome = planChangePatch({ ...account, slots }, 'standard');
    if ('skipped' in outcome) {
      console.log(`  SKIP ${row.email} ${accountId}: ${outcome.skipped}`);
      continue;
    }
    plan.push({
      accountId,
      email: row.email,
      previous: Object.fromEntries(ROLLBACK_FIELDS.map((f) => [f, account[f]])),
      set: outcome.patch.set,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rollbackPath = `placement-rollback-${stamp}.json`;
  const rollbackBody = JSON.stringify({ createdAt: new Date().toISOString(), accounts: plan.map(({ accountId, previous }) => ({ accountId, previous })) }, null, 2);
  fs.writeFileSync(rollbackPath, rollbackBody);
  console.log(`\nRollback file: ${rollbackPath}  (copy it out; contents repeated below)\n${rollbackBody}\n`);

  let placed = 0;
  for (const item of plan) {
    // Conditional on still being free, so a Stripe upgrade made in the meantime is never overwritten
    const result = await Account.updateOne({ _id: item.accountId, planId: 'free' }, { $set: item.set });
    const ok = result.modifiedCount === 1;
    if (ok) placed += 1;
    console.log(`  ${ok ? 'OK  ' : 'HM  '} ${item.email} ${item.accountId}${ok ? ' -> standard' : ' changed meanwhile: left as found'}`);
  }
  console.log(`\nPlaced ${placed} of ${plan.length} account(s) on Standard.\n`);
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });
