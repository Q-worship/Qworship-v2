import mongoose, { Schema, Document } from "mongoose";

/**
 * One claimed alert window for one third-party service.
 *
 * Exists so an outage is reported ONCE. A Deepgram refusal is not a single
 * event: the socket retries eight times, and every live console in every
 * church hits the same wall at the same moment. Without a claim, "tell an
 * admin immediately" becomes hundreds of identical notices and an inbox
 * nobody reads — which is the same as not being told.
 *
 * The claim is a unique index rather than a check-then-write, so several app
 * instances racing produce exactly one winner. Same reason the trial notices
 * claim their milestone before sending.
 */

export interface IVendorAlert extends Document {
  /** "deepgram", "openai", "groq", "stripe" — whatever raised it. */
  vendor: string;
  /** The cooldown bucket this alert belongs to. See VENDOR_ALERT_COOLDOWN_MS. */
  windowKey: string;
  /** Machine-readable cause: "payment_required", "unauthorized", "no_credits". */
  reason: string;
  /** What the vendor actually said, for the person reading the notice. */
  detail?: string;
  /** How many times it was reported inside this window, claim included. */
  occurrences: number;
  /** How many admins were notified, for the log line. */
  notified: number;
  createdAt: Date;
  updatedAt: Date;
}

const VendorAlertSchema = new Schema<IVendorAlert>(
  {
    vendor: { type: String, required: true },
    windowKey: { type: String, required: true },
    reason: { type: String, required: true },
    detail: String,
    occurrences: { type: Number, default: 1 },
    notified: { type: Number, default: 0 },
  },
  { timestamps: true },
);

// The claim. A second caller in the same window fails this and knows the
// alert has already gone out, rather than sending its own.
VendorAlertSchema.index({ vendor: 1, windowKey: 1 }, { unique: true });
// For a dashboard or a human asking "what has been failing lately".
VendorAlertSchema.index({ createdAt: -1 });

export const VendorAlert = mongoose.model<IVendorAlert>("VendorAlert", VendorAlertSchema);
