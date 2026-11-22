import mongoose, { Schema, Document } from "mongoose";

export interface IOrganization extends Document {
  name: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  phone?: string;
  website?: string;
  denomination?: string;
  size?: number;
  subscriptionType: "free" | "basic" | "premium" | "enterprise";
  subscriptionStatus: "active" | "inactive" | "trial" | "cancelled";
  activatedAt?: Date;
  ownerId: mongoose.Types.ObjectId;
  /** The Account whose slots this church consumes. */
  accountId?: mongoose.Types.ObjectId | null;
  /** The church this is a branch of. Null for a standalone or parent church. */
  parentOrganizationId?: mongoose.Types.ObjectId | null;
  referredBy?: mongoose.Types.ObjectId;
  referralCodeUsed?: string;
  campaignId?: mongoose.Types.ObjectId;
  hearAboutUsSource?: string[];
  /**
   * Owner + name + a one-minute bucket, set only at creation.
   *
   * The thing that makes "do not create this church twice" atomic rather
   * than hopeful. See `createChurchOnce`.
   */
  creationKey?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const OrganizationSchema = new Schema<IOrganization>(
  {
    name: { type: String, required: true },
    address: { type: String },
    city: { type: String },
    state: { type: String },
    zipCode: { type: String },
    country: { type: String },
    phone: { type: String },
    website: { type: String },
    denomination: { type: String },
    size: { type: Number },
    subscriptionType: {
      type: String,
      enum: ["free", "basic", "premium", "enterprise"],
      default: "free",
    },
    subscriptionStatus: {
      type: String,
      enum: ["active", "inactive", "trial", "cancelled"],
      default: "trial",
    },
    activatedAt: { type: Date },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", default: null, index: true },
    parentOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", default: null, index: true },
    referredBy: { type: Schema.Types.ObjectId, ref: "User" },
    referralCodeUsed: { type: String },
    campaignId: { type: Schema.Types.ObjectId, ref: "Campaign" },
    hearAboutUsSource: { type: [String], default: [] },
    creationKey: { type: String, default: undefined },
  },
  { timestamps: true },
);

/*
 * UNIQUE AND SPARSE, AND BOTH WORDS MATTER.
 *
 * Unique is what stops a double-submit: two requests a millisecond apart
 * compute the same key, and the second insert is refused by the database
 * rather than by a check that both of them passed. A plain look-before-you-
 * leap cannot do that — 32 duplicate groups in production, 15 of them under
 * a second apart, are what look-before-you-leap produced.
 *
 * Sparse is what keeps it from being the unique index this project
 * deliberately does NOT want on (ownerId, name). 1,721 existing churches
 * carry no `creationKey` and are not compared with each other or with
 * anything new; only two creations in the same minute collide. An owner who
 * genuinely wants a second church of the same name next week still gets it.
 */
OrganizationSchema.index({ creationKey: 1 }, { unique: true, sparse: true });

export const Organization = mongoose.model<IOrganization>(
  "Organization",
  OrganizationSchema,
);
