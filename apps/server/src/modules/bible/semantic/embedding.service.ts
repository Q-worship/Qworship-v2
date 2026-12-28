// TYPES ONLY. The library itself is imported inside getExtractor(), because
// importing it loads onnxruntime's native binary: a static import here put
// that on the server's boot path, and a host that could not load it (alpine)
// lost the whole server rather than this one feature.
import type { FeatureExtractionPipeline } from "@xenova/transformers";

/**
 * Turning text into vectors, LOCALLY, for semantic verse search.
 *
 * Runs a small sentence-embedding model in this process. No API, no key, no
 * per-call cost, and nothing to fail when a venue's wifi does.
 *
 * WHY LOCAL RATHER THAN AN API, since the codebase already has an OpenAI
 * client. Two reasons, and the first is the one that decided it:
 *
 *  - The Live Console deliberately reads Bible text from IndexedDB so it
 *    survives bad wifi on the one morning of the week that matters. A
 *    suggestion engine that needs a network call per window of speech breaks
 *    that exactly when it is least affordable.
 *  - Cost lands on the hours model. Transcription is $0.46/hr and the whole
 *    30-hour allowance derives from that single number; per-minute inference
 *    would add a second cost line to every streaming hour. Local embedding
 *    costs CPU we already pay for.
 *
 * (The immediate prompt was cruder: the OpenAI account ran out of credits
 * mid-build. But the reasons above are why it was not simply topped up.)
 *
 * WHAT IT CAN DO THAT THE SHINGLE INDEX CANNOT. Asked for "worry and anxiety",
 * this scores Philippians 4:6 at 0.44 against 0.08 for Psalm 23 and -0.03 for
 * John 3:16. The KJV renders that verse "Be careful for nothing" -- the word
 * anxiety never appears -- so no word index can reach it, however it is tuned.
 *
 * DEPLOYMENT. The model is ~90 MB, downloaded on first use and cached. In a
 * container that cache must either be writable or baked into the image, or
 * every cold start re-downloads it. Set TRANSFORMERS_CACHE to a persistent
 * path. `onnxruntime-node` is a NATIVE binary linked against glibc, with no
 * WASM fallback under Node, so the image must be glibc-based and not alpine.
 * It also has no darwin/x64 binary from 1.30, which is why this uses this
 * transformers build rather than the newest one: it runs on an Intel Mac.
 */

/** 384 dimensions, ~90 MB, and good enough for verse-length text. */
const DEFAULT_MODEL = "Xenova/all-MiniLM-L6-v2";
/** A local batch is about memory, not an API limit. */
export const EMBED_BATCH = 64;

export const embeddingModel = () => process.env.EMBEDDING_MODEL || DEFAULT_MODEL;

/**
 * Vector length, FIXED BY THE MODEL rather than chosen.
 *
 * Unlike a hosted embedding API there is no dimensions parameter to shorten
 * it, so this is a statement of fact about the model, not a tuning knob. It is
 * stored on every row so a model change can be detected: 384 numbers per verse
 * is ~91 MB across the KJV.
 */
export const embeddingDims = () => Number(process.env.EMBEDDING_DIMS || 384);

let extractor: Promise<FeatureExtractionPipeline> | null = null;

async function loadExtractor(): Promise<FeatureExtractionPipeline> {
  const { pipeline, env } = await import("@xenova/transformers");
  if (process.env.TRANSFORMERS_CACHE) env.cacheDir = process.env.TRANSFORMERS_CACHE;
  return pipeline("feature-extraction", embeddingModel());
}

/**
 * Load the model once, on first use.
 *
 * Deliberately lazy, like the KJV shingle index: a server that never embeds
 * anything should not pay ~10s and ~90 MB of download at boot.
 */
function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractor) {
    extractor = loadExtractor().catch((err) => {
      // Clear the cache so a transient download failure can be retried rather
      // than poisoning every later call with the same rejected promise.
      extractor = null;
      throw err;
    });
  }
  return extractor;
}

/** Embed a batch of texts, in the order given. */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extract = await getExtractor();
  // Mean pooling over tokens, then normalised to unit length -- which is what
  // makes cosine similarity below a plain dot product and keeps verses of
  // very different lengths comparable.
  const output = await extract(texts, { pooling: "mean", normalize: true });
  const flat = output.tolist() as number[][];
  if (flat.length !== texts.length) {
    throw new Error(`embedded ${flat.length} texts, expected ${texts.length}`);
  }
  return flat;
}

/** Embed one piece of text — an operator's search, or a window of speech. */
export async function embedOne(text: string): Promise<number[]> {
  const [vector] = await embedTexts([text]);
  return vector;
}

/**
 * Cosine similarity between two vectors.
 *
 * Pure, and used for the in-process search when there is no Atlas vector index
 * to query: 31,103 vectors of 384 numbers is ~12M multiply-adds, tens of
 * milliseconds. Fine for a typed search; too slow to run against every window
 * of speech, which is what a vector index would be for.
 *
 * Takes ArrayLike rather than number[] so a Float32Array view can be scored
 * directly. That is not a detail: see verseSearch.service.ts for what copying
 * these into plain arrays cost.
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
