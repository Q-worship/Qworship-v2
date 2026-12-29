import { VendorAlert } from "./vendorAlert.model.js";
import { createNotification } from "./notification.service.js";
import { User } from "../auth/auth.model.js";
import { emailConfigured, sendVendorCreditEmail } from "../auth/email.service.js";

/**
 * Tell an admin, now, when a paid third party stops serving us.
 *
 * Written after Deepgram began answering 402 on every connection: hands-free
 * Bible — the core feature — was dead for every church, and the only trace was
 * a stack trace in a server log nobody was watching. The product kept
 * reporting "disconnected" as though it were a network blip. An unpaid vendor
 * is not a technical fault and will not fix itself, so the people who can pay
 * it have to hear about it on the day rather than from a customer.
 *
 * ONE ALERT PER WINDOW, and that is the whole difficulty. A refusal is never a
 * single event: the Deepgram socket retries eight times, every live console in
 * every church meets the same wall at the same moment, and several app
 * instances are watching. Alerting per occurrence would mean hundreds of
 * identical notices, which is indistinguishable from not being told. The claim
 * is a unique index, so exactly one caller per window wins and the rest only
 * increment a counter.
 *
 * NOTHING HERE THROWS. It is called from inside failure handling, often on a
 * live socket mid-service; an alert that breaks the thing it is reporting on
 * would be worse than silence.
 */

/** One alert per vendor per six hours: four a day at worst, never a storm. */
export const VENDOR_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export type VendorFailureReason = "payment_required" | "unauthorized" | "no_credits" | "rate_limited";

const REASON_TEXT: Record<VendorFailureReason, string> = {
  payment_required: "is refusing requests because the account needs payment",
  unauthorized: "is rejecting our credentials",
  no_credits: "has no credits remaining",
  rate_limited: "is rate limiting us persistently",
};

/** Which features stop when a given vendor does, in words an admin can act on. */
const IMPACT: Record<string, string> = {
  deepgram: "Hands-free Bible has stopped working for every church: no transcription, no verse detection and no voice commands.",
  openai: "Sermon manuscripts, the help chat and AI scores on related scripture have stopped working. Manuscripts can run on Groq in the meantime.",
  groq: "Sermon manuscripts and AI scores on related scripture have stopped working. They can run on OpenAI in the meantime.",
};

export const vendorAlertWindow = (at: Date = new Date()) =>
  String(Math.floor(at.getTime() / VENDOR_ALERT_COOLDOWN_MS));

export interface VendorFailure {
  vendor: string;
  reason: VendorFailureReason;
  /** What the vendor said. Shown to the admin, so keep it short and literal. */
  detail?: string;
}

/**
 * Report a billing-shaped failure from a third party.
 *
 * Returns how many admins were told — 0 when the window was already claimed,
 * which is the normal case for everything after the first failure.
 */
export async function reportVendorFailure({ vendor, reason, detail }: VendorFailure): Promise<number> {
  const windowKey = vendorAlertWindow();

  try {
    // The claim. An upsert rather than a create so a loser still records that
    // it happened: the occurrence count is what tells an admin whether this is
    // one bad minute or a wall everybody is hitting.
    const existing = await VendorAlert.findOneAndUpdate(
      { vendor, windowKey },
      { $inc: { occurrences: 1 }, $setOnInsert: { reason, detail } },
      { upsert: true, new: false },
    ).lean();

    // A document came back, so this window was already claimed and the alert
    // has gone out. Count it and say nothing.
    if (existing) return 0;

    const admins = await User.find({ role: { $in: ["admin", "superadmin"] }, isActive: true })
      .select("_id email firstName")
      .lean();

    if (admins.length === 0) {
      console.error(
        `[VendorAlert] ${vendor} ${REASON_TEXT[reason]} and there is NO ADMIN USER to tell.`,
      );
      return 0;
    }

    const impact = IMPACT[vendor] ?? "Some features that depend on it have stopped working.";
    const title = `${vendor} ${REASON_TEXT[reason]}`;
    const message = `${impact}${detail ? ` The service said: ${detail}.` : ""} This will not fix itself — the account needs attention.`;

    await Promise.all(
      admins.map((admin) =>
        createNotification({
          userId: admin._id as any,
          type: "vendor_credit_exhausted",
          category: "system",
          title,
          message,
          icon: "alert-triangle",
          metadata: { vendor, reason, detail },
        }),
      ),
    );

    // In-app only reaches somebody who opens Q-worship. The whole point of
    // this is the Sunday morning where nobody does, so it goes to an inbox
    // too — the one place in this product where billing email is unarguable,
    // since the alternative is a congregation finding out first.
    if (emailConfigured()) {
      await Promise.all(
        admins
          .filter((admin) => admin.email)
          .map((admin) =>
            sendVendorCreditEmail(admin.email as string, admin.firstName as string | undefined, {
              vendor,
              headline: title,
              impact,
              detail,
            }).catch((err) =>
              console.error(`[VendorAlert] Email to ${admin.email} failed:`, err?.message ?? err),
            ),
          ),
      );
    } else {
      console.warn("[VendorAlert] Email is not configured; admins were told in-app only.");
    }

    await VendorAlert.updateOne({ vendor, windowKey }, { $set: { notified: admins.length } });
    console.error(`[VendorAlert] ${title} — ${admins.length} admin(s) notified.`);
    return admins.length;
  } catch (err: any) {
    // Deliberately swallowed: see the note at the top.
    console.error(`[VendorAlert] Could not report ${vendor} failure:`, err?.message ?? err);
    return 0;
  }
}

/**
 * Read an HTTP status as a billing failure, or not one at all.
 *
 * 402 and 401 are unambiguous. 429 is NOT treated as billing by default --
 * ordinary rate limiting is a transient fact of life and alerting on it would
 * train admins to ignore these -- so a caller that knows better (an OpenAI
 * "no credits remaining" arrives as a 429) passes the reason itself.
 */
export function billingReasonForStatus(status: number): VendorFailureReason | null {
  if (status === 402) return "payment_required";
  if (status === 401) return "unauthorized";
  return null;
}

/**
 * Report an SDK error if, and only if, it is a billing failure.
 *
 * Shaped for the OpenAI client (which Groq also speaks through), where the
 * giveaway is not the status alone: running out of credit arrives as a 429,
 * the same status as ordinary rate limiting, and the difference is in the
 * message. Alerting on every 429 would train an admin to ignore these.
 *
 * Returns true when it reported something, so a caller can say "no credits"
 * rather than "generation failed" to whoever pressed the button.
 */
export async function reportIfVendorBillingError(vendor: string, error: unknown): Promise<boolean> {
  const reason = billingReasonForError(error);
  if (!reason) return false;

  const { status = 0, message = "" } = (error ?? {}) as { status?: number; message?: string };
  await reportVendorFailure({
    vendor,
    reason,
    detail: String(message).slice(0, 200) || `HTTP ${status}`,
  });
  return true;
}

/** Whether an SDK error is a billing failure, and which. Pure, so it is tested. */
export function billingReasonForError(error: unknown): VendorFailureReason | null {
  const status = Number((error as { status?: number })?.status ?? 0);
  const message = String((error as { message?: string })?.message ?? "");

  let reason = billingReasonForStatus(status);
  // "You have no credits remaining", "billing hard limit reached", "quota".
  // Links are dropped first: Groq ends every ordinary rate-limit message with
  // "Upgrade today at .../settings/billing", which is not a billing failure.
  const said = message.replace(/https?:\/\/\S+/g, "");
  if (!reason && status === 429 && /credit|billing|quota|insufficient|payment/i.test(said)) {
    reason = "no_credits";
  }
  return reason;
}
