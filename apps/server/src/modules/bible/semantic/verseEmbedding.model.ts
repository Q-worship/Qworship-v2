import mongoose, { Schema, Document } from "mongoose";

/**
 * One verse, as a vector, so a verse can be found by MEANING rather than by
 * the words it contains.
 *
 * This is the half quote mode cannot do. Its shingle index finds a verse
 * somebody is READING; nothing in it can find a verse ABOUT forgiveness when
 * the word forgiveness is never said. Both the operator-typed topical search
 * and, later, the thematic suggestion engine read from this collection.
 *
 * Deliberately a separate collection from `Bible`, not a field on it: the
 * vectors are large, they are rebuilt whenever the model changes, and nothing
 * that serves Bible text to the app should carry them around.
 *
 * KJV ONLY, for now, and for a licensing reason rather than a technical one.
 * The KJV is out of copyright, so indexing and embedding it is safe. Whether
 * embedding the other twelve translations is a derivative work is a question
 * per publisher and has to be answered before any of them is embedded.
 */

export interface IVerseEmbedding extends Document {
  /** Translation key, lower case, as the Bible service uses it. */
  version: string;
  book: string;
  chapter: number;
  verse: number;
  /** The text that was embedded, kept so a re-run can tell if it changed. */
  text: string;
  /**
   * The embedding model, so a model change can be detected and rebuilt.
   *
   * Named `embeddingModel` rather than `model` because Mongoose's Document
   * already has a `model` — a field of that name typechecks as a function.
   */
  embeddingModel: string;
  /** Vector length. Stored because it is a deliberate cost/quality choice. */
  dims: number;
  embedding: number[];
  createdAt: Date;
  updatedAt: Date;
}

const VerseEmbeddingSchema = new Schema<IVerseEmbedding>(
  {
    version: { type: String, required: true, default: "kjv" },
    book: { type: String, required: true },
    chapter: { type: Number, required: true },
    verse: { type: Number, required: true },
    text: { type: String, required: true },
    embeddingModel: { type: String, required: true },
    dims: { type: Number, required: true },
    embedding: { type: [Number], required: true },
  },
  { timestamps: true },
);

// One row per verse per translation. The unique key is what makes the build
// resumable and safe to re-run: a verse already embedded is matched, not
// duplicated.
VerseEmbeddingSchema.index({ version: 1, book: 1, chapter: 1, verse: 1 }, { unique: true });
// Lets a rebuild find everything from a superseded model without a scan.
VerseEmbeddingSchema.index({ embeddingModel: 1, dims: 1 });

export const VerseEmbedding = mongoose.model<IVerseEmbedding>(
  "VerseEmbedding",
  VerseEmbeddingSchema,
);
