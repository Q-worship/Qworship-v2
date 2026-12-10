import { TRIAL_HOURS, entitlementsFor } from "@qworship/shared";

/**
 * What a superadmin's trial and plan changes mean for the BILLING ACCOUNT.
 *
 * The Trial management screen was built when a person's plan lived on the User
 * (`trialEndDate`, `trialStatus`, `planType` ...). Billing, hours and feature
 * gates now read the Account, so an extension or a plan change made there
 * looked like it worked and changed nothing: the user was still on 2 free hours
 * and the premium features stayed locked.
 *
 * Everything here is pure - it takes the account as it is and says what to
 * write - so the rules can be read and tested without a database. The caller
 * does the writing.
 */

/** The fields of an Account these rules read. */
export interface AccountFields {
  planId?: string;
  status?: string;
  slots?: number;
  hoursPerChurch?: number;
  trialStartedAt?: Date | string | null;
  trialEndsAt?: Date | string | null;
  trialHours?: number;
  stripeSubscriptionId?: string | null;
  bonusHours?: number;
}

/** What to write: fields to set, and fields to remove. */
export interface AccountPatch {
  set: Record<string, unknown>;
  unset: string[];
}

export type PatchOutcome = { patch: AccountPatch } | { skipped: string };

/** Paying for Standard right now. Same test as the capability and entitlement services. */
export const isPaidAccount = (account: AccountFields): boolean =>
  account.planId === "standard" && account.status !== "cancelled";

/** Paid through a live Stripe subscription: only Stripe may change that. */
export const isBilledThroughStripe = (account: AccountFields): boolean =>
  isPaidAccount(account) && Boolean(account.stripeSubscriptionId);

/** The longest an admin may grant, so a typo cannot hand out a year of transcription. */
export const MAX_BONUS_HOURS = 500;

/**
 * Give a lapsed or running trial a new end date.
 *
 * A paid account has no trial to extend and is never turned back into one.
 * The trial's start date and hours budget are kept when there are some (they
 * are the record of the one trial an account gets) and filled in when there
 * are not. The notices already sent are cleared so the new end date is warned
 * about again.
 */
export function trialExtensionPatch(
  account: AccountFields,
  newEnd: Date,
  now: Date = new Date(),
): PatchOutcome {
  if (isPaidAccount(account)) {
    return { skipped: "this church is on a paid plan, so there is no trial to extend" };
  }
  return {
    patch: {
      set: {
        status: "trialing",
        trialEndsAt: newEnd,
        trialStartedAt: account.trialStartedAt ?? now,
        trialHours: account.trialHours ?? TRIAL_HOURS,
      },
      unset: ["trialNoticesSent"],
    },
  };
}

/** What the plan dialog's choices come to in the billing model, which has only free and standard. */
export type PlanChoice = "standard" | "free" | "trial";

/**
 * Read the plan dialog's four fields.
 *
 * The dialog still offers the old tiers (starter, essential, cloud_pro ...),
 * which no longer exist; only whether the person is PAYING matters now.
 * Anything that does not clearly say so returns null and changes nothing.
 */
export function planChoiceFor(input: {
  planType?: string;
  accountType?: string;
  subscriptionStatus?: string;
  trialStatus?: string;
}): PlanChoice | null {
  const { planType, accountType, subscriptionStatus, trialStatus } = input;
  if (subscriptionStatus === "active" || trialStatus === "converted" || accountType === "paid") {
    return "standard";
  }
  if (subscriptionStatus === "cancelled") return "free";
  // Checked before "inactive": billing writes "inactive" onto EVERY unpaid person, including
  // somebody in the middle of a trial, so it cannot be read as "end their trial" by itself
  if (subscriptionStatus === "trial" || trialStatus === "active") return "trial";
  if (subscriptionStatus === "inactive") return "free";
  if (planType === "free") return "free";
  return null;
}

/**
 * Apply a plan choice to an account.
 *
 *  - standard: granted without a subscription (nobody is billed), with the
 *    hours Standard carries. A church that already pays through Stripe is left
 *    alone.
 *  - free: back to the free plan and its hours. A live Stripe subscription is
 *    left alone: ending it here would leave Stripe charging for nothing.
 *  - trial: only with a future end date, the same as extending.
 */
export function planChangePatch(
  account: AccountFields,
  choice: PlanChoice | null,
  options: { trialEnd?: Date | null; now?: Date } = {},
): PatchOutcome {
  const now = options.now ?? new Date();

  if (choice === "standard") {
    if (isPaidAccount(account)) {
      return { skipped: "this church is already on the Standard plan" };
    }
    const standard = entitlementsFor("standard", Math.max(1, account.slots ?? 1));
    return {
      patch: {
        set: {
          planId: "standard",
          status: "active",
          slots: Math.max(account.slots ?? 1, standard.slots),
          hoursPerChurch: standard.hoursPerChurch,
          // Granted, not bought: there is nothing to charge
          monthlyPrice: 0,
        },
        unset: [],
      },
    };
  }

  if (choice === "free") {
    if (isBilledThroughStripe(account)) {
      return { skipped: "this church pays through Stripe; cancel the subscription there" };
    }
    if (account.planId === "free" && account.status === "active") {
      return { skipped: "this church is already on the free plan" };
    }
    const free = entitlementsFor("free");
    return {
      patch: {
        set: {
          planId: "free",
          status: "active",
          hoursPerChurch: free.hoursPerChurch,
          purchasedSlots: 0,
          monthlyPrice: 0,
        },
        unset: [],
      },
    };
  }

  if (choice === "trial") {
    const end = options.trialEnd;
    if (!end || end <= now) {
      return { skipped: "a trial needs a future end date - use Extend first" };
    }
    // Saving the dialog must never SHORTEN a trial that is already running; only Extend moves
    // an end date, and only by the amount the admin chose
    const runsUntil = account.trialEndsAt ? new Date(account.trialEndsAt) : null;
    if (account.status === "trialing" && runsUntil && runsUntil >= end) {
      return { skipped: "its trial already runs to the same date or longer" };
    }
    return trialExtensionPatch(account, end, now);
  }

  return { skipped: "nothing in the plan choice changes the billing account" };
}

/**
 * Extra hands-free hours for every church on an account, on top of its plan.
 *
 * Absolute, not additive: the number given is what the account ends up with,
 * and 0 takes the grant away. That makes pressing the button twice harmless.
 */
export function bonusHoursPatch(hours: unknown): PatchOutcome {
  const value = typeof hours === "string" ? Number(hours) : hours;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return { skipped: "hours must be a number, zero or more" };
  }
  if (value > MAX_BONUS_HOURS) {
    return { skipped: `hours cannot be more than ${MAX_BONUS_HOURS}` };
  }
  return { patch: { set: { bonusHours: Math.round(value * 100) / 100 }, unset: [] } };
}

/** The account as the admin screen shows it. */
export interface AccountSummary {
  planId: string;
  status: string;
  paid: boolean;
  trialEndsAt: string | null;
  /** Hands-free hours each church gets (the plan's, or the trial's), with any grant included */
  allowanceHours: number;
  bonusHours: number;
}
