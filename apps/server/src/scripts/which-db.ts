import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

/**
 * Says which database this shell is pointed at, before anything writes to it.
 *
 * Worth a script because the two targets are one character apart. The
 * production URI carries NO database name — it ends at the host, so the
 * driver lands on its own default — while staging names `staging` in the
 * path. Nothing in a log line distinguishes them unless you go looking, and
 * "which database did that seed just run against" is not a question anybody
 * should be answering after the fact.
 *
 *   pnpm whichdb            → whatever .env says (production)
 *   pnpm whichdb staging    → .env.staging
 *
 * Read-only. It counts documents in three collections and prints nothing
 * from inside them: enough to tell a seeded staging database from a live one
 * at a glance, without putting customer data on a terminal.
 */

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("MONGODB_URI is not set.");
  process.exit(1);
}

// Parsed rather than connected-to, so the destination is on screen before any
// socket opens. Credentials are stripped: this output gets pasted into chats.
const withoutCredentials = uri.replace(/\/\/[^@]*@/, "//");
const path = withoutCredentials.split("://")[1]?.split("?")[0] ?? "";
const [host, database] = [path.split("/")[0], path.split("/")[1] || ""];

console.log(`host:     ${host}`);
console.log(`database: ${database || "(none in URI — the driver's default)"}`);
console.log(
  `scheduler: ${process.env.DISABLE_SCHEDULER === "true" ? "disabled" : "ENABLED — it writes"}`,
);
console.log(
  `email:     ${process.env.BREVO_SMTP_KEY ? "CONFIGURED — mail can leave" : "not configured"}`,
);

await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
const db = mongoose.connection.db;
if (!db) {
  console.error("Connected, but no database handle — check the URI's path.");
  process.exit(1);
}
console.log(`\nconnected to: ${db.databaseName}`);

for (const name of ["users", "organizations", "accounts"]) {
  const count = await db.collection(name).estimatedDocumentCount();
  console.log(`  ${name.padEnd(14)} ${count}`);
}

await mongoose.disconnect();
