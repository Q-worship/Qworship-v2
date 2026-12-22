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
 * Dry run by default, and the dry run is the point. It reports what would be
 * embedded, the token estimate, and how much room the vectors will take, all
 * without spending anything.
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
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

  // ~4 characters per token is the usual rule of thumb; good enough to size a
  // one-off, not good enough to quote as a bill.
  const characters = todo.reduce((sum, v) => sum + v.text.length, 0);
  const estimatedTokens = Math.round(characters / 4);
  // BSON stores each number as an 8-byte double.
  const storageMb = Math.round((todo.length * dims * 8) / (1024 * 1024));

  console.log(`\n${apply ? "APPLYING" : "DRY RUN"} — model ${model}, ${dims} dimensions.`);
  console.log(`  verses in the KJV      ${verses.length.toLocaleString()}`);
  console.log(`  already embedded       ${existing.size.toLocaleString()}${rebuild ? " (ignored: --rebuild)" : ""}`);
  console.log(`  to embed now           ${todo.length.toLocaleString()}${limit ? ` (capped by --limit ${limit})` : ""}`);
  console.log(`  estimated tokens       ~${estimatedTokens.toLocaleString()} (at ~4 chars/token)`);
  console.log(`  vectors will occupy    ~${storageMb} MB in Mongo`);
  console.log(
    `\n  Check the current price per million tokens before applying; at any` +
      `\n  recent embedding rate this is a one-off cost of cents, not dollars,` +
      `\n  but it is not this script's place to assert a figure.`,
  );
  if (dims === 1536) {
    console.log(
      `\n  NOTE: 1,536 dimensions puts ~380 MB of vectors in the cluster for a` +
        `\n  Bible that is 6 MB as text. EMBEDDING_DIMS=512 is ~127 MB.`,
    );
  }

  if (todo.length === 0) {
    console.log(`\nNothing to do.\n`);
    return;
  }

  if (!apply) {
    console.log(`\nNothing was written. Re-run with --apply.\n`);
    return;
  }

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
      await VerseEmbedding.bulkWrite(
        batch.map((v, n) => ({
          updateOne: {
            filter: { version: "kjv", book: v.book, chapter: v.chapter, verse: v.verse },
            update: {
              $set: { text: v.text, embeddingModel: model, dims, embedding: vectors[n] },
            },
            upsert: true,
          },
        })),
      );
      written += batch.length;
    } catch (err: any) {
      // A failed batch is left undone rather than retried here: the run is
      // resumable, so the cheapest recovery is to run it again.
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
