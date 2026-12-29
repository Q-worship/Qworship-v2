import { VerseEmbedding } from "./verseEmbedding.model.js";
import fs from "fs";
import {
  embedOne,
  embeddingModel,
  embeddingDims,
  cosineSimilarity,
} from "./embedding.service.js";
import { readSnapshot, KJV_SOURCE_PATH } from "./verseSnapshot.js";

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
 * The vectors come from the LOCAL SNAPSHOT when there is one, and from Mongo
 * otherwise. The snapshot is preferred because it is the same data without the
 * 91 MB transfer that this cluster drops — see verseSnapshot.ts.
 *
 * The vectors are held in memory after the first search. ~91 MB for the whole
 * KJV, loaded once, which is the same trade the KJV shingle index already
 * makes at ~80 MB: a cost paid only by a process that actually uses it. Note
 * that a process running BOTH engines carries both, which is worth remembering
 * before this is put on a small instance.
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
  /**
   * ArrayLike so a snapshot row can be a Float32Array VIEW over one shared
   * buffer, while a Mongo row stays a plain array.
   */
  embedding: ArrayLike<number>;
}

let cache: { model: string; dims: number; vectors: LoadedVector[] } | null = null;

/** Drop the in-memory vectors, so a rebuild is picked up without a restart. */
export function clearVerseVectorCache(): void {
  cache = null;
}

/**
 * Vectors fetched per round trip.
 *
 * One `find()` for the whole index pulls ~91 MB in a single long-running
 * cursor, and that is exactly the operation this cluster drops: the first
 * replay died on `PoolClearedOnNetworkError` from a server monitor timeout
 * part-way through, losing the lot. Pages of 500 are ~1.5 MB each, short
 * enough to survive a wobble and cheap enough to retry.
 */
const LOAD_PAGE = 500;
const LOAD_ATTEMPTS = 4;
const LOAD_BACKOFF_MS = 500;

/**
 * Read the index in pages, keyed on `_id`, retrying each page.
 *
 * Paged rather than streamed with a cursor because a cursor cannot be resumed
 * from where it broke: one network blip and the whole 91 MB is re-fetched. A
 * page knows its own last `_id`, so a retry re-reads 500 documents, not
 * 31,103.
 */
/**
 * Read the index from the local snapshot, if there is a usable one.
 *
 * Preferred over the database because it is the same data without the
 * network: a file read of ~48 MB takes under a second, where pulling the
 * equivalent from Atlas failed three times on this connection. Verse order in
 * the snapshot is `kjv.json`'s own, which is why no references or text are
 * stored in it — both come from that file.
 */
function loadFromSnapshot(model: string, dims: number): LoadedVector[] | null {
  const snapshot = readSnapshot(undefined, { model, dims });
  if (!snapshot) return null;

  const verses: Array<{ book: string; chapter: number; verse: number; text: string }> = JSON.parse(
    fs.readFileSync(KJV_SOURCE_PATH, "utf-8"),
  );
  if (verses.length !== snapshot.meta.count) {
    console.warn(
      `[VerseSearch] Snapshot holds ${snapshot.meta.count} vectors for ${verses.length} verses; ignoring it.`,
    );
    return null;
  }

  const loaded: LoadedVector[] = new Array(verses.length);
  for (let i = 0; i < verses.length; i++) {
    const verse = verses[i];
    loaded[i] = {
      book: verse.book,
      chapter: verse.chapter,
      verse: verse.verse,
      text: verse.text,
      // A VIEW over the snapshot's one buffer, not a copy.
      //
      // This was a copy first, on the reasoning that a view would keep the
      // whole 48 MB buffer alive behind every row. That was wrong in the way
      // that matters: the buffer is SHARED, so 31,103 views cost 48 MB
      // between them, while 31,103 plain arrays store every float as a 64-bit
      // double -- 95 MB, plus per-array overhead, plus eighteen seconds spent
      // converting. The replay was killed for running the machine out of
      // memory before it produced a single number.
      embedding: snapshot.vectors.subarray(i * dims, (i + 1) * dims),
    };
  }
  console.log(`[VerseSearch] Loaded ${loaded.length.toLocaleString()} vectors from the local snapshot.`);
  return loaded;
}

let loading: Promise<LoadedVector[]> | null = null;

/** The vectors, loaded once however many callers ask while they are loading. */
async function loadVectors(): Promise<LoadedVector[]> {
  if (cache && cache.model === embeddingModel() && cache.dims === embeddingDims()) {
    return cache.vectors;
  }
  // Cleared either way, so a failed load is retried by the next caller.
  loading ??= readVectors().finally(() => {
    loading = null;
  });
  return loading;
}

/** Pay the one-off cost of the first search ahead of time: the verses and the model. */
export async function warmVerseSearch(): Promise<void> {
  await Promise.all([loadVectors(), embedOne("grace")]);
}

async function readVectors(): Promise<LoadedVector[]> {
  const model = embeddingModel();
  const dims = embeddingDims();

  const fromFile = loadFromSnapshot(model, dims);
  if (fromFile) {
    cache = { model, dims, vectors: fromFile };
    return cache.vectors;
  }

  const vectors: LoadedVector[] = [];
  let after: unknown = null;

  for (;;) {
    const filter: Record<string, unknown> = { version: "kjv", embeddingModel: model, dims };
    if (after) filter._id = { $gt: after };

    let page: Array<Record<string, any>> | null = null;
    let lastError: unknown;
    for (let attempt = 0; attempt < LOAD_ATTEMPTS; attempt++) {
      try {
        page = await VerseEmbedding.find(filter)
          .select("book chapter verse text embedding")
          .sort({ _id: 1 })
          .limit(LOAD_PAGE)
          .lean();
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
        if (attempt < LOAD_ATTEMPTS - 1) {
          await new Promise((resolve) => setTimeout(resolve, LOAD_BACKOFF_MS * 2 ** attempt));
        }
      }
    }
    if (lastError) throw lastError;
    if (!page || page.length === 0) break;

    for (const row of page) {
      vectors.push({
        book: row.book,
        chapter: row.chapter,
        verse: row.verse,
        text: row.text,
        embedding: row.embedding,
      });
    }
    after = page[page.length - 1]._id;
    if (page.length < LOAD_PAGE) break;
  }

  cache = { model, dims, vectors };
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
