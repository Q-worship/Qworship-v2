import dotenv from "dotenv";
import { connectDB } from "../core/db.js";
import {
  searchVersesByMeaning,
  verseIndexStatus,
} from "../modules/bible/semantic/verseSearch.service.js";

dotenv.config();

/**
 * READ ONLY. Search the verse index from a terminal, before there is any UI.
 *
 * Exists so the engine can be judged before anything is built on top of it: if
 * the answers here are poor, no amount of panel design will save them.
 *
 *   pnpm --filter @qworship/server search:verses "worry and anxiety"
 */
async function run() {
  const query = process.argv.slice(2).filter((a) => !a.startsWith("--")).join(" ");
  await connectDB();

  const status = await verseIndexStatus();
  console.log(`\n  index: ${status.embedded.toLocaleString()} verses, ${status.model}, ${status.dims}d`);
  if (status.embedded === 0) {
    console.log(`  Nothing embedded yet. Run: pnpm --filter @qworship/server embed:kjv --apply\n`);
    return;
  }
  if (!query) {
    console.log(`  Give it something to search for.\n`);
    return;
  }

  const started = Date.now();
  const hits = await searchVersesByMeaning(query, { limit: 8 });
  console.log(`  "${query}" — ${hits.length} hits in ${Date.now() - started}ms\n`);
  for (const hit of hits) {
    console.log(`  ${hit.score.toFixed(3)}  ${hit.book} ${hit.chapter}:${hit.verse}`);
    console.log(`         ${hit.text.slice(0, 96)}${hit.text.length > 96 ? "..." : ""}`);
  }
  console.log();
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
