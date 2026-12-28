import dotenv from 'dotenv';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { connectDB } from '../src/core/db.js';
import { getJwtSecret } from '../src/modules/auth/auth.middleware.js';
import { User } from '../src/modules/auth/auth.model.js';
import { Organization } from '../src/modules/organization/organization.model.js';
import { Membership } from '../src/modules/organization/membership.model.js';
import { Account } from '../src/modules/organization/account.model.js';
import { BranchInvite, INVITE_TTL_DAYS, generateInviteCode } from '../src/modules/organization/branch-invite.model.js';
import { UsageCounter, usagePeriod } from '../src/modules/usage/usage.model.js';
dotenv.config();

/**
 * Seeds a demo network on a LOCAL or STAGING database so the account screens
 * can be looked at with realistic data.
 *
 * Sign in with DEMO_EMAIL / DEMO_PASSWORD below. These are throwaway test
 * credentials for a throwaway database and are deliberately committed, so
 * anyone can reproduce the demo.
 *
 * TWO accounts are seeded, because one was not enough to look at:
 * DEMO_EMAIL is a four-church network on Standard, and FREE_EMAIL is a single
 * church on free. The free one is the only way to see a locked control at
 * all — on Standard, and on a trial, every one of them is open.
 */
export const DEMO_EMAIL = 'pastor@demo.qworship.test';
export const DEMO_PASSWORD = 'DemoPass123!';
export const FREE_EMAIL = 'free@demo.qworship.test';
export const FREE_PASSWORD = 'DemoPass123!';

/**
 * Where this is allowed to write.
 *
 * A local database needs no ceremony. Anything else must name itself: the
 * URI's database path has to be exactly `staging` AND the shell has to say
 * SEED_TARGET=staging, which only .env.staging sets. Two conditions rather
 * than one because this script DELETES before it writes, and the production
 * URI differs from the staging one by a single path segment — a typo that a
 * regex on the hostname alone would wave straight through, since both are
 * the same cluster.
 */
function assertSeedable(uri: string): void {
  if (/127\.0\.0\.1|localhost/.test(uri)) return;

  const path = uri.split('://')[1]?.split('?')[0] ?? '';
  const database = path.split('/')[1] || '';
  if (database === 'staging' && process.env.SEED_TARGET === 'staging') return;

  throw new Error(
    `Refusing to seed: ${database ? `database "${database}"` : 'a URI with no database name'} ` +
    'is neither local nor the declared staging database. ' +
    'Run `pnpm seed:staging`, which loads .env.staging.',
  );
}

async function main() {
  // Checked BEFORE connecting. A refusal should not have opened a socket to
  // whatever it was about to refuse.
  assertSeedable(process.env.MONGODB_URI || '');
  await connectDB();
  await Promise.all([
    User.deleteMany({ email: /@demo\.qworship\.test$/ }),
    Organization.deleteMany({ name: /^Demo / }),
  ]);
  // Re-seeding must not leave the previous run's account rows behind: an
  // owner holding two live accounts is the exact thing `audit:trials` flags.
  await Account.deleteMany({ ownerId: { $nin: await User.distinct('_id') } });

  const now = new Date();
  const user = await User.create({
    email: DEMO_EMAIL,
    password: await bcrypt.hash(DEMO_PASSWORD, 10),
    firstName: 'Ade', lastName: 'Okafor',
    emailVerified: true, isActive: true,
    // The guards send a user with no trial to onboarding, so this account is
    // seeded as already converted rather than freshly signed up.
    onboardingStatus: 'completed', onboardingCompletedAt: now,
    selectedFeatures: ['presentations', 'bible'],
    trialStatus: 'converted', subscriptionStatus: 'active',
    accountType: 'premium', planType: 'cloud_pro',
    trialActivatedAt: now, trialStartDate: now,
    trialEndDate: new Date(now.getTime() + 365 * 86400000),
  });
  const account = await Account.create({
    ownerId: user._id, planId: 'standard', packs: 1,
    slots: 10, monthlyHours: 20, monthlyPrice: 15.99, status: 'active',
  });

  const names: Array<[string, string, string, number]> = [
    ['Demo Grace Chapel', 'Lagos', 'Nigeria', 6.4],
    ['Demo Grace Chapel Ikeja', 'Ikeja', 'Nigeria', 3.1],
    ['Demo Grace Chapel Lekki', 'Lekki', 'Nigeria', 2.2],
    ['Demo Grace Chapel Abuja', 'Abuja', 'Nigeria', 0.6],
  ];
  let parentId: any = null;
  for (const [name, city, country, hours] of names) {
    const org = await Organization.create({
      name, city, country, ownerId: user._id, accountId: account._id,
      parentOrganizationId: parentId,
    });
    if (!parentId) parentId = org._id;
    await Membership.updateOne({ userId: user._id, organizationId: org._id }, { $set: { role: 'owner' } }, { upsert: true });
    await UsageCounter.updateOne(
      { organizationId: org._id, period: usagePeriod() },
      { $set: { billableSeconds: hours * 3600 } }, { upsert: true },
    );
  }
  await User.updateOne({ _id: user._id }, { $set: { activeOrganizationId: parentId } });

  await BranchInvite.create({
    accountId: account._id, parentOrganizationId: parentId, method: 'code',
    code: generateInviteCode(), invitedBy: user._id, state: 'pending',
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86400000),
  });
  await BranchInvite.create({
    accountId: account._id, parentOrganizationId: parentId, method: 'email',
    email: 'office@portharcourt.example', invitedBy: user._id, state: 'pending',
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86400000),
  });

  /*
    A second, much smaller account: one church, on free.

    `trialStartedAt` is deliberately UNSET. An account that has never trialed
    reads as `hasEverTrialed: false`, so `trialExpired` is false and the route
    guard leaves it alone — this is a church settled on free, which is a
    customer in good standing, not a lock-out. Setting a past trial date here
    would seed the one state the guard redirects away from, and the locked
    controls would never be reached.
  */
  const freeUser = await User.create({
    email: FREE_EMAIL,
    password: await bcrypt.hash(FREE_PASSWORD, 10),
    firstName: 'Tayo', lastName: 'Bello',
    emailVerified: true, isActive: true,
    onboardingStatus: 'completed', onboardingCompletedAt: now,
    selectedFeatures: ['presentations', 'bible'],
    trialStatus: 'converted', subscriptionStatus: 'inactive',
    accountType: 'free', planType: 'free',
  });
  const freeAccount = await Account.create({
    ownerId: freeUser._id, planId: 'free', slots: 1, status: 'active',
  });
  const freeChurch = await Organization.create({
    name: 'Demo Free Chapel', city: 'Ibadan', country: 'Nigeria',
    ownerId: freeUser._id, accountId: freeAccount._id,
  });
  await Membership.updateOne(
    { userId: freeUser._id, organizationId: freeChurch._id },
    { $set: { role: 'owner' } }, { upsert: true },
  );
  await User.updateOne({ _id: freeUser._id }, { $set: { activeOrganizationId: freeChurch._id } });
  // Most of the free plan's two hours already spent, so the usage screens have
  // something to show and the 80% warning is one short session away.
  await UsageCounter.updateOne(
    { organizationId: freeChurch._id, period: usagePeriod() },
    { $set: { billableSeconds: 1.5 * 3600 } }, { upsert: true },
  );

  const token = jwt.sign({ id: String(user._id) }, getJwtSecret(), { expiresIn: '12h' });
  console.log('');
  console.log(`Seeded into "${mongoose.connection.db.databaseName}". Sign in at /login with:`);
  console.log(`  Standard network:  ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  console.log(`  Free, one church:  ${FREE_EMAIL} / ${FREE_PASSWORD}  (locked controls live here)`);
  console.log('');
  console.log('Then open /dashboard-organization or /dashboard-subscription.');
  console.log(`Bearer token (12h), for curl: ${token}`);
  await mongoose.connection.close();
}
main().catch(async e => { console.error(e); try { await mongoose.connection.close(); } catch {} process.exit(1); });
