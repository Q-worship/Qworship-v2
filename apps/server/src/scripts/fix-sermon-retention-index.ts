import dotenv from "dotenv";
import { connectDB } from "../core/db.js";
import { SermonTranscript } from "../modules/sermons/sermon.model.js";

dotenv.config();

/**
 * Remove a TTL index on `retainUntil`, leaving the plain index behind.
 *
 * Needed because retention was briefly written as a TTL index, and because
 * `autoIndex` is on: merely CONNECTING with the old model built the index, so
 * any machine that ran `audit:sermons` or the backfill in that window created
 * it in whatever database it was pointed at. Taking the option out of the
 * schema does not take the index out of Mongo — Mongoose creates indexes and
 * never drops them.
 *
 * Why it matters, rather than being untidy: a TTL DELETES the document. An
 * approved manuscript is supposed to be REDACTED — the spoken transcript
 * removed, the pastor's work kept — and a TTL cannot do that. Left in place it
 * would quietly delete the one thing the sweep exists to protect, and it would
 * do it before the sweep's next hourly tick ever ran.
 *
 * Safe and idempotent: it drops only an index on `retainUntil` that carries
 * `expireAfterSeconds`, recreates the plain index the sweep queries on, and
 * says so when there was nothing to do. It never touches a document.
 *
 *   pnpm --filter @qworship/server fix:sermon-retention-index
 */
async function run() {
  await connectDB();
  const collection = SermonTranscript.collection;

  const indexes = (await collection.indexes()) as Array<{
    name?: string;
    key?: Record<string, unknown>;
    expireAfterSeconds?: number;
  }>;

  const ttl = indexes.filter(
    (i) => i.key?.retainUntil !== undefined && i.expireAfterSeconds !== undefined,
  );

  if (ttl.length === 0) {
    console.log("\nNo TTL index on retainUntil. Nothing to do.\n");
    return;
  }

  for (const index of ttl) {
    console.log(`Dropping ${index.name} (expireAfterSeconds ${index.expireAfterSeconds})...`);
    await collection.dropIndex(index.name!);
  }

  // Put back the plain index the sweep's "what is due" query reads. Mongoose
  // would build it on the next boot anyway; doing it here means the fix leaves
  // the collection in its final shape rather than half of it.
  await collection.createIndex({ retainUntil: 1 });
  console.log("Recreated the plain index on retainUntil.\n");
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
