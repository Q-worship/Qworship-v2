import dotenv from "dotenv";
import fs from "fs";
import {
  embedTexts,
  embeddingModel,
  embeddingDims,
  EMBED_BATCH,
} from "../modules/bible/semantic/embedding.service.js";
import {
  writeSnapshot,
  readSnapshot,
  snapshotExists,
  DEFAULT_SNAPSHOT_PATH,
  KJV_SOURCE_PATH,
} from "../modules/bible/semantic/verseSnapshot.js";

dotenv.config();

/**
 * Build the verse index as a local file. NO DATABASE, NO NETWORK.
 *
 * Written because reading the index back out of Atlas does not work from here:
 * three attempts to pull 91 MB died on server monitor timeouts, the last one
 * ten minutes in having used four seconds of CPU. The vectors are a pure
 * function of `kjv.json` and a model name, so they can simply be recomputed
 * locally and kept in a file — which also means evaluation no longer depends
 * on network weather.
 *
 * It does not read or write Mongo at all. The database copy made by
 * `embed:kjv` stays as it is, for whenever an Atlas vector index is set up.
 *
 * SLOW AND UNATTENDED: about 100ms a verse on WASM, so roughly 55 minutes for
 * the whole KJV. It writes once at the end, to a temporary name that is then
 * moved, so a run that is interrupted leaves no half-index behind — but it
 * also means an interrupted run has to start over. Leave it alone.
 *
 *   pnpm --filter @qworship/server snapshot:verses
 *   pnpm --filter @qworship/server snapshot:verses --force   (rebuild)
 */

interface KjvVerse {
  book: string;
  chapter: number;
  verse: number;
  text: string;
}

async function run() {
  const force = process.argv.includes("--force");
  const model = embeddingModel();
  const dims = embeddingDims();

  if (!force && snapshotExists()) {
    const existing = readSnapshot(DEFAULT_SNAPSHOT_PATH, { model, dims });
    if (existing) {
      console.log(
        `\nA usable snapshot already exists: ${existing.meta.count.toLocaleString()} verses, ` +
          `${existing.meta.model}, ${existing.meta.dims}d.\nPass --force to rebuild.\n`,
      );
      return;
    }
  }

  const source = fs.statSync(KJV_SOURCE_PATH);
  const verses: KjvVerse[] = JSON.parse(fs.readFileSync(KJV_SOURCE_PATH, "utf-8"));

  console.log(`\nBuilding ${DEFAULT_SNAPSHOT_PATH}.bin`);
  console.log(`  verses      ${verses.length.toLocaleString()}`);
  console.log(`  model       ${model}, ${dims} dimensions`);
  console.log(`  file size   ~${Math.round((verses.length * dims * 4) / (1024 * 1024))} MB`);
  console.log(`  cost        none — local CPU only; expect around an hour\n`);

  const vectors = new Float32Array(verses.length * dims);
  const started = Date.now();

  for (let i = 0; i < verses.length; i += EMBED_BATCH) {
    const batch = verses.slice(i, i + EMBED_BATCH);
    const embedded = await embedTexts(batch.map((v) => v.text));
    if (embedded.length !== batch.length) {
      throw new Error(`embedded ${embedded.length} of ${batch.length} at offset ${i}`);
    }
    for (let n = 0; n < embedded.length; n++) {
      const vector = embedded[n];
      if (vector.length !== dims) {
        throw new Error(`verse ${i + n} returned ${vector.length} dimensions, expected ${dims}`);
      }
      vectors.set(vector, (i + n) * dims);
    }

    const done = Math.min(i + EMBED_BATCH, verses.length);
    const rate = done / ((Date.now() - started) / 1000);
    process.stdout.write(
      `\r  ${done.toLocaleString()}/${verses.length.toLocaleString()} ` +
        `(${Math.round(rate)}/s, ~${Math.max(0, Math.round((verses.length - done) / rate / 60))} min left)   `,
    );
  }

  writeSnapshot(DEFAULT_SNAPSHOT_PATH, vectors, {
    model,
    dims,
    count: verses.length,
    sourceVerses: verses.length,
    sourceBytes: source.size,
  });

  console.log(
    `\n\n  Wrote ${verses.length.toLocaleString()} vectors in ` +
      `${Math.round((Date.now() - started) / 60000)} minutes.\n`,
  );
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
