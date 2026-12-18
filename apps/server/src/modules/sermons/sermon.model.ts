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
  /** When Mongo deletes this document. See RETENTION_DAYS. */
  retainUntil?: Date;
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
 * NOTE WHAT THIS DELETES. There is no exception for an approved manuscript: a
 * manuscript a pastor edited and approved in March is gone in June along with
 * the transcript it came from. That was chosen over keeping manuscripted
 * sermons indefinitely. If it is ever revisited, the change is to stop
 * stamping `retainUntil` where it is set — `SermonRecorder.end`,
 * `createSermon` and `backfill:sermon-retention` — once `approvedAt` is set,
 * plus an unset on rows already stamped.
 *
 * The client shows the date, because a pastor should never discover this by
 * finding a sermon missing.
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
  },
  { timestamps: true }
);

SermonTranscriptSchema.index({ userId: 1, updatedAt: -1 });
// Per-church reporting, and the only way to find a church's sermons in order
// to delete them.
SermonTranscriptSchema.index({ organizationId: 1, serviceDate: -1 });
// Retention. Mongo deletes a document once `retainUntil` passes; a document
// with no `retainUntil` is never touched, which is what leaves the rows
// written before this field alone until the backfill stamps them.
SermonTranscriptSchema.index({ retainUntil: 1 }, { expireAfterSeconds: 0 });

export const SermonTranscript = mongoose.model<ISermonTranscript>(
  "SermonTranscript",
  SermonTranscriptSchema
);
