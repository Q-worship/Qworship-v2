import mongoose from "mongoose";
import { Account, hoursPerChurchOf } from "../organization/account.model.js";
import { Organization } from "../organization/organization.model.js";
import { pickOwnersAccount } from "../organization/account.service.js";
import {
  type AccountFields,
  type AccountPatch,
  type AccountSummary,
  type PatchOutcome,
  isPaidAccount,
  trialExtensionPatch,
} from "./admin-account.rules.js";

/**
 * The database half of the superadmin's trial and plan tools.
 *
 * The rules (what an extension or a plan choice means for an account) are in
 * `admin-account.rules.ts` and have no database in them; this finds the right
 * accounts and writes what the rules decided.
 */

type Id = mongoose.Types.ObjectId | string;

const toUpdate = (patch: AccountPatch): any => ({
  $set: patch.set,
  ...(patch.unset.length
    ? { $unset: Object.fromEntries(patch.unset.map((field) => [field, 1])) }
    : {}),
});

/**
 * Every account this person's churches are billed on: the accounts they own, plus any a
 * church of theirs points at. Duplicate accounts exist from before "one account per owner",
 * and a church may be on either, so changing only one could change the wrong one.
 */
export async function accountsOfUser(userId: Id): Promise<any[]> {
  const owned = await Account.find({ ownerId: userId }).sort({ createdAt: 1 }).lean();
  const churches = await Organization.find({ ownerId: userId }).select("accountId").lean();

  const known = new Set(owned.map((account: any) => String(account._id)));
  const extraIds = churches
    .map((church: any) => church.accountId)
    .filter((id: any) => id && !known.has(String(id)));
  const extra = extraIds.length
    ? await Account.find({ _id: { $in: extraIds } }).lean()
    : [];
  return [...owned, ...extra];
}

export interface ApplyResult {
  /** The person has a billing account at all */
  hadAccount: boolean;
  /** Accounts that were changed */
  updated: number;
  /** Why the others were left alone, one line each */
  skipped: string[];
}

/** Apply what `make` decides to every account of one user. */
export async function applyToUserAccounts(
  userId: Id,
  make: (account: AccountFields) => PatchOutcome,
): Promise<ApplyResult> {
  const accounts = await accountsOfUser(userId);
  const result: ApplyResult = { hadAccount: accounts.length > 0, updated: 0, skipped: [] };

  for (const account of accounts) {
    const outcome = make(account as AccountFields);
    if ("skipped" in outcome) {
      result.skipped.push(outcome.skipped);
      continue;
    }
    await Account.updateOne({ _id: account._id }, toUpdate(outcome.patch));
    result.updated += 1;
  }
  return result;
}

/**
 * Give many users' accounts a new trial end date, each its own.
 *
 * One read of the accounts and one bulk write, because "extend everyone whose trial
 * lapsed" can be well over a thousand people. Paid accounts are skipped.
 */
export async function extendAccountsForUsers(
  pairs: { userId: Id; newEnd: Date }[],
): Promise<{ updated: number; skippedPaid: number }> {
  if (pairs.length === 0) return { updated: 0, skippedPaid: 0 };

  const endByOwner = new Map(pairs.map((pair) => [String(pair.userId), pair.newEnd]));
  const ownerIds = [...endByOwner.keys()];

  const owned = await Account.find({ ownerId: { $in: ownerIds } }).lean();
  const churches = await Organization.find({ ownerId: { $in: ownerIds } })
    .select("ownerId accountId")
    .lean();

  // Account -> the end date of the person it belongs to (the later, if several claim it)
  const endByAccount = new Map<string, Date>();
  const claim = (accountId: unknown, ownerId: unknown) => {
    const end = endByOwner.get(String(ownerId));
    if (!accountId || !end) return;
    const key = String(accountId);
    const existing = endByAccount.get(key);
    if (!existing || end > existing) endByAccount.set(key, end);
  };
  owned.forEach((account: any) => claim(account._id, account.ownerId));
  churches.forEach((church: any) => claim(church.accountId, church.ownerId));

  const accountIds = [...endByAccount.keys()];
  const accounts = await Account.find({ _id: { $in: accountIds } }).lean();

  const operations: any[] = [];
  let skippedPaid = 0;
  for (const account of accounts as any[]) {
    const end = endByAccount.get(String(account._id))!;
    const outcome = trialExtensionPatch(account, end);
    if ("skipped" in outcome) {
      skippedPaid += 1;
      continue;
    }
    operations.push({ updateOne: { filter: { _id: account._id }, update: toUpdate(outcome.patch) } });
  }

  if (operations.length > 0) await Account.bulkWrite(operations, { ordered: false });
  return { updated: operations.length, skippedPaid };
}

/** An account as the admin screen shows it. */
export function summarizeAccount(account: any): AccountSummary {
  return {
    planId: String(account.planId ?? "free"),
    status: String(account.status ?? "active"),
    paid: isPaidAccount(account),
    trialEndsAt: account.trialEndsAt ? new Date(account.trialEndsAt).toISOString() : null,
    allowanceHours: hoursPerChurchOf(account),
    bonusHours: account.bonusHours || 0,
  };
}

/** The account that speaks for each of these users, for the list and the plan dialog. */
export async function summariesForUsers(userIds: Id[]): Promise<Map<string, AccountSummary>> {
  const summaries = new Map<string, AccountSummary>();
  if (userIds.length === 0) return summaries;

  const accounts = await Account.find({ ownerId: { $in: userIds } })
    .sort({ createdAt: 1 })
    .lean();
  const byOwner = new Map<string, any[]>();
  for (const account of accounts as any[]) {
    const key = String(account.ownerId);
    byOwner.set(key, [...(byOwner.get(key) ?? []), account]);
  }
  for (const [ownerId, owned] of byOwner) {
    const chosen = pickOwnersAccount(owned);
    if (chosen) summaries.set(ownerId, summarizeAccount(chosen));
  }
  return summaries;
}

export async function summaryForUser(userId: Id): Promise<AccountSummary | null> {
  return (await summariesForUsers([userId])).get(String(userId)) ?? null;
}
