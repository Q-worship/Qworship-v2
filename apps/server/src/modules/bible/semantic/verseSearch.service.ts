import { VerseEmbedding } from "./verseEmbedding.model.js";
import {
  embedOne,
  embeddingModel,
  embeddingDims,
  cosineSimilarity,
} from "./embedding.service.js";

/**
 * Find verses by MEANING: "forgiveness", "worry and anxiety", "God provides".
 *
 * Scores in this process rather than in Atlas, deliberately for now. An Atlas
 * vector index is a dashboard step nobody has taken yet, and 31,103 vectors of
 * 384 numbers is ~12M multiply-adds — tens of milliseconds, which is fine for
 * something an operator typed and waits for. It would NOT be fine run against
 * every window of speech, which is when the index becomes necessary rather
 * than nice.
 *
 * The vectors are held in memory after the first search. ~91 MB for the whole
 * KJV, loaded once, which is the same trade the KJV shingle index already
 * makes at ~80 MB: a cost paid only by a process that actually uses it.
 */

export interface VerseHit {
  book: string;
  chapter: number;
  verse: number;
  text: string;
  /** Cosine similarity, 0–1 in practice. For ORDERING, not for display. */
  score: number;
}

interface LoadedVector {
  book: string;
  chapter: number;
  verse: number;
  text: string;
  embedding: number[];
}

let cache: { model: string; dims: number; vectors: LoadedVector[] } | null = null;

/** Drop the in-memory vectors, so a rebuild is picked up without a restart. */
export function clearVerseVectorCache(): void {
  cache = null;
}

async function loadVectors(): Promise<LoadedVector[]> {
  const model = embeddingModel();
  const dims = embeddingDims();
  if (cache && cache.model === model && cache.dims === dims) return cache.vectors;

  const rows = await VerseEmbedding.find({ version: "kjv", embeddingModel: model, dims })
    .select("book chapter verse text embedding")
    .lean();

  cache = {
    model,
    dims,
    vectors: rows.map((r) => ({
      book: r.book,
      chapter: r.chapter,
      verse: r.verse,
      text: r.text,
      embedding: r.embedding,
    })),
  };
  return cache.vectors;
}

/**
 * The best `limit` verses for a query.
 *
 * Returns [] for an empty query and for an unbuilt index — never an error and
 * never a guess. A search surface that has nothing to search should show
 * nothing, not fail: the same failing-open trade hours, storage and
 * capabilities all make.
 */
export async function searchVersesByMeaning(
  query: string,
  { limit = 10, minScore = 0.2 }: { limit?: number; minScore?: number } = {},
): Promise<VerseHit[]> {
  const trimmed = query?.trim();
  if (!trimmed) return [];

  const vectors = await loadVectors();
  if (vectors.length === 0) return [];

  const queryVector = await embedOne(trimmed);

  const scored: VerseHit[] = [];
  for (const v of vectors) {
    const score = cosineSimilarity(queryVector, v.embedding);
    // A floor, because the nearest verse to a query about nothing in
    // particular is still SOME verse. Ten irrelevant results read as a broken
    // search; none reads as no match, which is the truth.
    if (score < minScore) continue;
    scored.push({ book: v.book, chapter: v.chapter, verse: v.verse, text: v.text, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/** How much of the Bible is currently searchable, for diagnostics and UI. */
export async function verseIndexStatus(): Promise<{
  embedded: number;
  model: string;
  dims: number;
}> {
  const model = embeddingModel();
  const dims = embeddingDims();
  const embedded = await VerseEmbedding.countDocuments({
    version: "kjv",
    embeddingModel: model,
    dims,
  });
  return { embedded, model, dims };
}
