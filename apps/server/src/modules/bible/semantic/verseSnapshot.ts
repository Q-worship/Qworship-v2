import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/**
 * The verse index as a FILE, not a database table.
 *
 * The vectors are derived data from two fixed inputs: the KJV, which never
 * changes, and a model name. That makes them the same kind of thing as quote
 * mode's shingle index — built from the same `kjv.json`, held in memory, in no
 * database at all.
 *
 * Keeping them only in Mongo cost a 91 MB transfer on every cold start, and
 * this cluster drops exactly that operation: three attempts died on server
 * monitor timeouts, one of them ten minutes in with four seconds of CPU used.
 * Paging made it resumable, not fast.
 *
 * WHAT THIS IS FOR, honestly: local work and evaluation, where it removes the
 * network from the loop entirely and a replay can iterate in minutes. It can
 * also serve production if the file is shipped — but note the file is ~48 MB
 * and takes most of an hour of CPU to generate, so it is neither committed nor
 * built during a Docker build. For production at scale the right answer
 * remains an Atlas vector index, where only the top results cross the wire.
 *
 * FORMAT. Two files beside each other:
 *   <name>.bin   float32 vectors, count × dims, in kjv.json's own order
 *   <name>.json  { model, dims, count, sourceVerses, sourceBytes }
 *
 * Order is the whole trick: the vectors are in exactly the order the verses
 * appear in `kjv.json`, so the snapshot stores no references and no verse text
 * — both are read from that file, which the server already ships. It keeps the
 * snapshot to vectors alone and makes a mismatch impossible to ignore, because
 * the metadata records how many verses and how many bytes the source had. A
 * changed Bible file invalidates the snapshot loudly rather than silently
 * attaching every verse to its neighbour's meaning.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Where a snapshot lives unless told otherwise. Gitignored; generated. */
export const DEFAULT_SNAPSHOT_PATH =
  process.env.VERSE_SNAPSHOT || path.join(__dirname, "..", "data", "kjv-embeddings");

export const KJV_SOURCE_PATH = path.join(__dirname, "..", "data", "kjv.json");

export interface SnapshotMeta {
  model: string;
  dims: number;
  count: number;
  /** Verses in kjv.json when this was built. A mismatch invalidates it. */
  sourceVerses: number;
  /** Bytes of kjv.json when this was built. Catches an edited text. */
  sourceBytes: number;
}

const metaPathFor = (base: string) => `${base}.json`;
const binPathFor = (base: string) => `${base}.bin`;

export function snapshotExists(base = DEFAULT_SNAPSHOT_PATH): boolean {
  return fs.existsSync(metaPathFor(base)) && fs.existsSync(binPathFor(base));
}

export function writeSnapshot(
  base: string,
  vectors: Float32Array,
  meta: SnapshotMeta,
): void {
  fs.mkdirSync(path.dirname(base), { recursive: true });
  // Written to a temporary name and moved, so an interrupted write cannot
  // leave a half-file that loads as a valid-looking index.
  const tmp = `${binPathFor(base)}.partial`;
  fs.writeFileSync(tmp, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength));
  fs.renameSync(tmp, binPathFor(base));
  fs.writeFileSync(metaPathFor(base), JSON.stringify(meta, null, 2));
}

export interface LoadedSnapshot {
  meta: SnapshotMeta;
  /** One flat array; verse i occupies [i*dims, (i+1)*dims). */
  vectors: Float32Array;
}

/**
 * Read a snapshot, or explain why it cannot be used.
 *
 * Returns null rather than throwing when there is simply no snapshot — the
 * caller then falls back to the database, which is the normal state on a fresh
 * clone. A snapshot that EXISTS but does not match is a different matter and
 * says so: using it would silently misattribute every verse.
 */
export function readSnapshot(
  base = DEFAULT_SNAPSHOT_PATH,
  expect: { model: string; dims: number },
): LoadedSnapshot | null {
  if (!snapshotExists(base)) return null;

  const meta: SnapshotMeta = JSON.parse(fs.readFileSync(metaPathFor(base), "utf-8"));
  const reasons: string[] = [];
  if (meta.model !== expect.model) reasons.push(`built with ${meta.model}, want ${expect.model}`);
  if (meta.dims !== expect.dims) reasons.push(`${meta.dims} dimensions, want ${expect.dims}`);

  const source = fs.statSync(KJV_SOURCE_PATH);
  if (meta.sourceBytes !== source.size) {
    reasons.push(`kjv.json was ${meta.sourceBytes} bytes, is now ${source.size}`);
  }

  const bin = fs.readFileSync(binPathFor(base));
  const expectedBytes = meta.count * meta.dims * 4;
  if (bin.byteLength !== expectedBytes) {
    reasons.push(`expected ${expectedBytes} bytes of vectors, found ${bin.byteLength}`);
  }

  if (reasons.length > 0) {
    console.warn(`[VerseSnapshot] Ignoring ${base}: ${reasons.join("; ")}.`);
    return null;
  }

  return {
    meta,
    vectors: new Float32Array(bin.buffer, bin.byteOffset, meta.count * meta.dims),
  };
}
