import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { connectDB } from "../core/db.js";
import { VerseEmbedding } from "../modules/bible/semantic/verseEmbedding.model.js";
import {
  embedTexts,
  embeddingModel,
  embeddingDims,
  EMBED_BATCH,
} from "../modules/bible/semantic/embedding.service.js";

dotenv.config();

/**
 * Embed the KJV, once, so verses can be found by meaning.
 *
 * This is the foundation under BOTH planned paths — the operator-typed topical
 * search and, later, the thematic suggestion engine — and under neither does
 * quote mode change: nothing here touches the shingle index or any live path.
 *
 * Dry run by default. It reports what would be embedded and how much room the
 * vectors will take. Embedding runs LOCALLY, so there is no bill to estimate
 * and nothing to approve -- the only cost is CPU time and the ~90 MB model
 * downloaded once on first use.
 *
 * SAFE TO RE-RUN. A verse already embedded with the SAME model and dimensions
 * is skipped, so an interrupted run resumes and a finished one is a no-op.
 * Changing EMBEDDING_DIMS or EMBEDDING_MODEL makes every row stale, and
 * --rebuild is how you say you meant that.
 *
 *   pnpm --filter @qworship/server embed:kjv                  (dry run)
 *   pnpm --filter @qworship/server embed:kjv --apply
 *   pnpm --filter @qworship/server embed:kjv --apply --rebuild
 *   pnpm --filter @qworship/server embed:kjv --apply --limit 500   (a sample first)
 *
 * It is slow and that is expected: a few hundred verses a second on WASM, so
 * the full KJV is minutes rather than seconds. It is a one-off, and resumable,
 * so there is no harm in stopping it.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Write attempts per batch, before the vectors are given up on. */
const WRITE_ATTEMPTS = 4;
/** First backoff; doubles. 1s, 2s, 4s rides out a half-minute of bad network. */
const WRITE_BACKOFF_MS = 1000;

const flag = (name: string) => process.argv.includes(`--${name}`);
const numberFlag = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = Number(process.argv[at + 1]);
  return Number.isFinite(value) ? value : undefined;
};

interface KjvVerse {
  book: string;
  chapter: number;
  verse: number;
  text: string;
}

async function run() {
  const apply = flag("apply");
  const rebuild = flag("rebuild");
  const limit = numberFlag("limit");
  const model = embeddingModel();
  const dims = embeddingDims();

  await connectDB();

  const file = path.join(__dirname, "..", "modules", "bible", "data", "kjv.json");
  const verses: KjvVerse[] = JSON.parse(fs.readFileSync(file, "utf-8"));

  // What is already done, so a resumed run does not pay twice. Only the key
  // is fetched: pulling 31k vectors back to decide what to skip would cost
  // more than the embedding.
  const existing = new Set<string>();
  if (!rebuild) {
    const done = await VerseEmbedding.find({ version: "kjv", embeddingModel: model, dims })
      .select("book chapter verse")
      .lean();
    for (const row of done) existing.add(`${row.book}|${row.chapter}|${row.verse}`);
  }

  const todo = verses
    .filter((v) => rebuild || !existing.has(`${v.book}|${v.chapter}|${v.verse}`))
    .slice(0, limit ?? undefined);

  // BSON stores each number as an 8-byte double.
  const storageMb = Math.round((todo.length * dims * 8) / (1024 * 1024));

  console.log(`\n${apply ? "APPLYING" : "DRY RUN"} — model ${model}, ${dims} dimensions.`);
  console.log(`  verses in the KJV      ${verses.length.toLocaleString()}`);
  console.log(`  already embedded       ${existing.size.toLocaleString()}${rebuild ? " (ignored: --rebuild)" : ""}`);
  console.log(`  to embed now           ${todo.length.toLocaleString()}${limit ? ` (capped by --limit ${limit})` : ""}`);
  console.log(`  vectors will occupy    ~${storageMb} MB in Mongo`);
  console.log(`  cost                   none — the model runs in this process`);

  if (todo.length === 0) {
    console.log(`\nNothing to do.\n`);
    return;
  }

  if (!apply) {
    console.log(`\nNothing was written. Re-run with --apply.\n`);
    return;
  }

  console.log(`\n  Loading the model (first run downloads ~90 MB)...`);
  let written = 0;
  let failed = 0;
  const started = Date.now();

  for (let i = 0; i < todo.length; i += EMBED_BATCH) {
    const batch = todo.slice(i, i + EMBED_BATCH);
    try {
      const vectors = await embedTexts(batch.map((v) => v.text));
      if (vectors.length !== batch.length) {
        throw new Error(`asked for ${batch.length} vectors, got ${vectors.length}`);
      }
      // One upsert per verse, keyed on the unique index, so re-running cannot
      // duplicate and a partial batch is simply re-done next time.
      const ops = batch.map((v, n) => ({
        updateOne: {
          filter: { version: "kjv", book: v.book, chapter: v.chapter, verse: v.verse },
          update: {
            $set: { text: v.text, embeddingModel: model, dims, embedding: vectors[n] },
          },
          upsert: true,
        },
      }));

      // THE WRITE IS RETRIED, THE EMBEDDING IS NOT. Two runs against Atlas
      // lost 9,280 verses to `secureConnect` and monitor timeouts -- every one
      // of them already embedded, the slow part done, and thrown away because
      // the write failed. Embedding is ~100ms a verse and the write is
      // milliseconds, so holding vectors we already have and trying again is
      // free next to redoing them on a later run.
      //
      // Upserts keyed on the unique index, so a retry after a write that
      // actually landed is harmless.
      let writeError: unknown;
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        try {
          await VerseEmbedding.bulkWrite(ops);
          writeError = undefined;
          break;
        } catch (err) {
          writeError = err;
          if (attempt < WRITE_ATTEMPTS - 1) {
            await new Promise((resolve) => setTimeout(resolve, WRITE_BACKOFF_MS * 2 ** attempt));
          }
        }
      }
      if (writeError) throw writeError;
      written += batch.length;
    } catch (err: any) {
      // Only after the retries: the run is resumable, so what is left here is
      // picked up by running it again.
      failed += batch.length;
      console.error(`  batch at ${i} failed: ${err?.message ?? err}`);
    }

    const done = Math.min(i + EMBED_BATCH, todo.length);
    const rate = done / ((Date.now() - started) / 1000);
    process.stdout.write(
      `\r  ${done.toLocaleString()}/${todo.length.toLocaleString()} verses` +
        ` (${Math.round(rate)}/s, ~${Math.max(0, Math.round((todo.length - done) / rate))}s left)   `,
    );
  }

  console.log(`\n\n  written ${written.toLocaleString()}, failed ${failed.toLocaleString()}`);
  if (failed) console.log(`  Re-run to pick up what failed; finished verses are skipped.`);
  console.log(
    `\n  NEXT: an Atlas vector search index on` +
      `\n  verseembeddings.embedding (${dims} dimensions, cosine) is a DASHBOARD` +
      `\n  step, like Adaptive Pricing — created in Atlas, not by this script.` +
      `\n  Until it exists, search falls back to scoring in process.\n`,
  );
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
