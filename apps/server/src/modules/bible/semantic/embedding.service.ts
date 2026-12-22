import OpenAI from "openai";

/**
 * Turning text into vectors, for semantic verse search.
 *
 * Uses the OpenAI client already in this codebase (`chat.service.ts` for FAQ
 * routing, `manuscript.service.ts` for sermon manuscripts), so this adds no
 * new dependency and no new credential.
 *
 * DIMENSIONS ARE A DELIBERATE COST CHOICE, not a default worth ignoring.
 * `text-embedding-3-small` returns 1,536 numbers per verse; across the KJV's
 * 31,103 verses, stored as BSON doubles, that is roughly 380 MB — which on a
 * modest Atlas tier is most of the cluster, for a Bible that occupies 6 MB as
 * text. The model supports shortening the vector, and 512 brings it to about
 * 127 MB. Set EMBEDDING_DIMS to change it; a change means a full rebuild,
 * which is why `dims` is stored on every row.
 *
 * NOT an offline path. The Live Console deliberately reads Bible text from
 * IndexedDB so it survives venue wifi; a semantic lookup that needs this
 * service does not. That is the reason the design keeps a small LOCAL topical
 * tier in front of it rather than making every suggestion depend on a network.
 */

const DEFAULT_MODEL = "text-embedding-3-small";
/** OpenAI accepts arrays; this is a request size, not a concurrency limit. */
export const EMBED_BATCH = 256;

export const embeddingModel = () => process.env.EMBEDDING_MODEL || DEFAULT_MODEL;
export const embeddingDims = () => Number(process.env.EMBEDDING_DIMS || 512);

let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (client) return client;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
  client = new OpenAI({ apiKey });
  return client;
}

/** Embed a batch of texts, in the order given. */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const response = await getClient().embeddings.create({
    model: embeddingModel(),
    dimensions: embeddingDims(),
    input: texts,
  });
  // The API documents index order, but the vectors are about to be written
  // against specific verses, so sort rather than trust it: a silent off-by-one
  // here would attach every verse to its neighbour's meaning, and nothing
  // downstream could detect it.
  return [...response.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

/** Embed one piece of text — an operator's search, or a window of speech. */
export async function embedOne(text: string): Promise<number[]> {
  const [vector] = await embedTexts([text]);
  return vector;
}

/**
 * Cosine similarity between two vectors.
 *
 * Pure, and used for the in-process fallback when there is no Atlas vector
 * index to search: 31,103 vectors of 512 numbers is ~16M multiply-adds, which
 * is tens of milliseconds — fine for a typed search, too slow to run against
 * every window of speech, which is what the Atlas index is for.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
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
