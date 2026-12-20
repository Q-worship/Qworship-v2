import mongoose, { Document, Schema, Types } from "mongoose";

// ── Manuscript shape ─────────────────────────────────────────────────────────
// The manuscript is stored as structured data, not formatted text, so any
// church template can lay it out however it likes (Phase 2 template editor).

export type ManuscriptBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "quote"; text: string; reference?: string };

export interface Manuscript {
  title: string;
  summary: string;
  mainScripture?: string;
  scriptureReferences: string[];
  blocks: ManuscriptBlock[];
  keyPoints: string[];
  discussionQuestions: string[];
}

export type ManuscriptProvider = "openai" | "groq";
export type ManuscriptStyle = "readable" | "verbatim";

export interface IManuscriptDraft {
  _id: Types.ObjectId;
  provider: ManuscriptProvider;
  model: string;
  style: ManuscriptStyle;
  manuscript: Manuscript;
  stats: {
    inputWords: number;
    outputWords: number;
    /** outputWords / inputWords — a low value means the AI summarised instead of editing. */
    retention: number;
    latencyMs: number;
    chunks: number;
  };
  createdAt: Date;
}

export interface ISermonTranscript extends Document {
  userId: Types.ObjectId;
  /**
   * The church this sermon was preached in, resolved the same way the usage
   * meter resolves it. Nullable, and best-effort: a session whose church
   * cannot be resolved is still recorded, because losing the sermon would be
   * worse than an unattributed row — the same trade hours and storage make.
   */
  organizationId?: Types.ObjectId | null;
  title?: string;
  preacher?: string;
  serviceDate: Date;
  source: "live" | "upload";
  status: "recording" | "ended";
  segments: { text: string; at: Date }[];
  references: {
    label: string;
    book: string;
    chapter: number;
    verseStart?: number;
    verseEnd?: number;
    at: Date;
  }[];
  wordCount: number;
  endedAt?: Date;
  manuscriptStatus: "none" | "generating" | "ready" | "failed";
  manuscriptError?: string;
  drafts: IManuscriptDraft[];
  /** The working copy the pastor reviews and edits (copied from a draft). */
  manuscript?: Manuscript;
  activeDraftId?: Types.ObjectId;
  approvedAt?: Date;
  /** When retention acts on this sermon. See RETENTION_DAYS. */
  retainUntil?: Date;
  /**
   * When the spoken transcript was removed but the manuscript was kept.
   *
   * Set by the retention sweep on a sermon whose manuscript a pastor approved:
   * `segments` is emptied and everything the pastor made survives. Unset means
   * the transcript is intact.
   */
  redactedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * How long a captured sermon is kept: ninety days from when it ended.
 *
 * A deliberate decision, not a default. Nothing pruned these before, so every
 * sermon Q-worship had ever transcribed was held forever — a permanent archive
 * of what pastors say, which is not a thing to own by accident.
 *
 * An approved manuscript is NOT deleted with it. The two live on one document
 * — `manuscript` sits beside `segments`, the verbatim speech — so exempting an
 * approved sermon from deletion would keep that speech forever and reinstate
 * the archive this exists to prevent. Instead the sweep REDACTS: the spoken
 * transcript goes, the manuscript, references and metadata stay. A pastor
 * keeps the thing they wrote and approved; we stop holding what was said. See
 * `retentionVerdictFor`.
 *
 * Enforced by `sweepExpiredSermons` on the scheduler, NOT by a TTL index: a
 * TTL can only delete a whole document, so it cannot redact. The cost of that
 * is a rule which can be switched off (`DISABLE_SCHEDULER`) where an index
 * could not, which is why `audit:sermons` reports anything overdue — a sweep
 * that has stopped should be visible rather than silent.
 *
 * The client shows the date, because a pastor should never discover any of
 * this by finding a sermon missing.
 */
export const RETENTION_DAYS = 90;

/** The expiry to stamp on a sermon that ended (or was uploaded) at `from`. */
export const retentionFrom = (from: Date = new Date()) =>
  new Date(from.getTime() + RETENTION_DAYS * 24 * 60 * 60 * 1000);

const ManuscriptDraftSchema = new Schema<IManuscriptDraft>(
  {
    provider: { type: String, enum: ["openai", "groq"], required: true },
    model: { type: String, required: true },
    style: { type: String, enum: ["readable", "verbatim"], default: "readable" },
    manuscript: { type: Schema.Types.Mixed, required: true },
    stats: {
      inputWords: Number,
      outputWords: Number,
      retention: Number,
      latencyMs: Number,
      chunks: Number,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const SermonTranscriptSchema = new Schema<ISermonTranscript>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", default: null, index: true },
    title: String,
    preacher: String,
    serviceDate: { type: Date, default: () => new Date() },
    source: { type: String, enum: ["live", "upload"], default: "live" },
    status: { type: String, enum: ["recording", "ended"], default: "recording" },
    segments: [{ _id: false, text: String, at: Date }],
    references: [
      {
        _id: false,
        label: String,
        book: String,
        chapter: Number,
        verseStart: Number,
        verseEnd: Number,
        at: Date,
      },
    ],
    wordCount: { type: Number, default: 0 },
    endedAt: Date,
    manuscriptStatus: {
      type: String,
      enum: ["none", "generating", "ready", "failed"],
      default: "none",
    },
    manuscriptError: String,
    drafts: [ManuscriptDraftSchema],
    manuscript: Schema.Types.Mixed,
    activeDraftId: Schema.Types.ObjectId,
    approvedAt: Date,
    retainUntil: Date,
    redactedAt: Date,
  },
  { timestamps: true }
);

SermonTranscriptSchema.index({ userId: 1, updatedAt: -1 });
// Per-church reporting, and the only way to find a church's sermons in order
// to delete them.
SermonTranscriptSchema.index({ organizationId: 1, serviceDate: -1 });
// Retention. A plain index, deliberately NOT a TTL: the sweep has to redact
// an approved sermon rather than delete it, which a TTL cannot do. This is
// what the sweep's "what is due" query reads. A document with no `retainUntil`
// is never due, which is what leaves the rows written before this field alone
// until the backfill stamps them.
SermonTranscriptSchema.index({ retainUntil: 1 });

export const SermonTranscript = mongoose.model<ISermonTranscript>(
  "SermonTranscript",
  SermonTranscriptSchema
);
