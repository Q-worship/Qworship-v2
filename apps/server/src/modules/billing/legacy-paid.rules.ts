import { type AccountFields, isPaidAccount } from "./admin-account.rules.js";

/**
 * Which owners PAID UNDER THE OLD SYSTEM and are sitting on a free account.
 *
 * Plans used to live on the User; Standard now lives on the Account, and the only things that
 * ever set it are a Stripe subscription, a gift and the admin tools. An owner who paid before
 * accounts existed was given a FREE account when theirs was created (their legacy flags were
 * read for the trial, never for the plan), so they pay and get 2 hands-free hours a month.
 *
 * The hard part is telling them from people who PAID AND STOPPED. `trialStatus: "converted"`
 * is no use: billing sets it when somebody pays and never clears it when the plan ends, so it
 * is on everybody who ever subscribed. Only a CURRENT paid flag counts:
 *
 *   - the owner's `subscriptionStatus` is "active" (billing writes "inactive" when a plan
 *     ends, so a stale "active" is the exception, not the rule), or
 *   - one of their churches is "active" on a type other than free (an admin or the referral
 *     programme marked it paying).
 *
 * Pure: it takes what was read and says what to do, so the rules can be read and tested
 * without a database. The script does the reading and the writing.
 */

export interface OwnerFlags {
  email?: string;
  subscriptionStatus?: string;
  trialStatus?: string;
  accountType?: string;
}

export interface ChurchFlags {
  name?: string;
  subscriptionStatus?: string;
  subscriptionType?: string;
}

export interface AccountFacts extends AccountFields {
  stripeCustomerId?: string | null;
}

/**
 * place:  clear evidence, nothing contradicting it. Safe to apply once the list has been read.
 * review: evidence, but something points the other way. Only applied when named on purpose.
 * skip:   not somebody to place, and why.
 */
export type PlacementOutcome = "place" | "review" | "skip";

export interface PlacementVerdict {
  outcome: PlacementOutcome;
  reasons: string[];
}

export function judgeOwner(input: {
  owner: OwnerFlags | null;
  churches: ChurchFlags[];
  accounts: AccountFacts[];
}): PlacementVerdict {
  const { owner, churches, accounts } = input;

  if (accounts.length === 0) {
    return {
      outcome: "skip",
      reasons: ["no billing account yet: one is created (free) when they next open billing; run this again after"],
    };
  }
  if (accounts.some(isPaidAccount)) {
    return { outcome: "skip", reasons: ["already on Standard"] };
  }
  const live = accounts.filter((account) => account.status !== "cancelled");
  if (live.length === 0) {
    return { outcome: "skip", reasons: ["every account is cancelled: a plan that ended"] };
  }

  const ownerPaid = owner?.subscriptionStatus === "active";
  const paidChurches = churches.filter(
    (church) =>
      church.subscriptionStatus === "active" &&
      Boolean(church.subscriptionType) &&
      church.subscriptionType !== "free",
  );

  if (!ownerPaid && paidChurches.length === 0) {
    const note =
      owner?.trialStatus === "converted"
        ? " (marked 'converted', which stays set after a plan ends, so it is not counted)"
        : "";
    return { outcome: "skip", reasons: [`no current paid flag on the owner or a church${note}`] };
  }

  const reasons: string[] = [];
  if (ownerPaid) reasons.push("owner is marked paid (subscriptionStatus active)");
  for (const church of paidChurches) {
    reasons.push(`church "${church.name ?? "?"}" is marked active on a ${church.subscriptionType} plan`);
  }

  const checks: string[] = [];
  if (live.some((account) => account.status === "trialing")) {
    checks.push("an account is in a trial");
  }
  if (live.some((account) => account.stripeCustomerId)) {
    checks.push("has a Stripe customer but no live subscription: may be a former subscriber");
  }
  if (!ownerPaid) {
    checks.push("only a church flag says paid, and that flag is also used for referral credit");
  }

  return {
    outcome: checks.length > 0 ? "review" : "place",
    reasons: [...reasons, ...checks.map((check) => `CHECK: ${check}`)],
  };
}
