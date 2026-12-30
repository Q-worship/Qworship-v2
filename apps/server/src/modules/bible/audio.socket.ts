import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import { DeepgramTranscriptionService } from "./deepgram.service.js";
import { BibleService } from "./bible.service.js";
import { FastBibleParser } from "./fast-bible-parser.js";
import { isBibleVersionCode } from "./bible-translations.js";
import { kjvQuoteIndex, normalizeQuoteText } from "./handsfreeBible/kjvQuoteIndex.js";
import { ThematicEngine } from "./semantic/thematicEngine.js";
import { judgeWithAI } from "./semantic/thematicJudge.js";
import { warmVerseSearch } from "./semantic/verseSearch.service.js";
import jwt from "jsonwebtoken";
import type { IncomingMessage } from "http";
import { getJwtSecret } from "../auth/auth.middleware.js";
import { SermonRecorder } from "../sermons/sermon.recorder.js";
import { getAllowedOrigins } from "../../config/origins.js";
import { chooseChurchForVoice, defaultVoiceChurchDeps } from "../usage/voice-church.js";
import { BYTES_PER_SECOND, UsageRecorder } from "../usage/usage.recorder.js";
import { AllowanceGuard, allowanceForOrganization } from "../usage/allowance.service.js";

/**
 * setupAudioSocket — QC56 Stage 3
 *
 * CHANGES FROM STAGE 2:
 * ─────────────────────────────────────────────────────────────────────────────
 * Fix 5 — Reference-keyed dedup with 5-second window (non-stop speaker fix):
 *
 *   PROBLEM: The Stage 2 dedup window was only 800ms. For a non-stop speaker
 *   who says "Genesis chapter 8 verse 12" and keeps talking, the predictive
 *   accumulator correctly projects the verse at ~800ms. But when speech_final
 *   eventually fires (potentially 5–10 seconds later, when the pastor finally
 *   pauses), the 800ms dedup window has expired and the same verse gets
 *   projected a SECOND TIME — interrupting the flow.
 *
 *   FIX: The dedup window is extended to 5000ms AND the dedup key is now
 *   based on the REFERENCE (book+chapter+verse) rather than the full command
 *   JSON. This means:
 *   - If the exact same verse was projected within the last 5 seconds, skip it
 *   - Different verses are never blocked (e.g. John 3:16 then John 3:17)
 *   - The 5-second window covers even the longest continuous speech segments
 *
 * PREDICTIVE ACCUMULATOR (unchanged from Stage 2):
 * ─────────────────────────────────────────────────────────────────────────────
 * A stateful PartialReferenceState accumulator tracks the progressive assembly
 * of a Bible reference across multiple Deepgram partial events:
 *
 *   t=0ms    partial: "On my way to church"
 *            → scan: no book found → skip
 *
 *   t=800ms  partial: "...as written in Matthew"
 *            → scan: book=Matthew detected → state.book set, waiting for chapter
 *            → UI notified: "book detected: Matthew"
 *
 *   t=1100ms partial: "...Matthew chapter one"
 *            → scan: book+chapter found → state.chapter=1 set, waiting for verse
 *
 *   t=1400ms partial: "...Matthew chapter one verse 5"
 *            → scan: FULL REFERENCE → fetch Matthew 1:5 → PROJECT immediately
 *            → speaker still saying "where we are reminded..."
 *
 *   t=1600ms speech_final fires → Tier 3 final confirms same ref → dedup skips
 *
 * Three-tier pipeline:
 *   Tier 1 (partial_raw): predictive accumulator + immediate full-ref detection
 *   Tier 2 (eot/utterance_end): flush accumulated partial on end-of-turn
 *   Tier 3 (final): final confirmation — dedup prevents double projection
 */

/** Tracks the progressive state of a reference being assembled from partials */
interface PartialReferenceState {
  book: string | null;
  chapter: number | null;
  verse: number | null;
  verseEnd: number | null;
  lastPartialText: string;
  bookDetectedAt: number;
}

/**
 * QC59b (V2 port): Guard against premature verse-1 projection on partials.
 *
 * When FastBibleParser matches only "Genesis chapter 2" (no verse spoken yet),
 * it returns verse_start=1 as a default. On a PARTIAL transcript this causes
 * Genesis 2:1 to project immediately — then corrects to the actual verse when
 * the number is finally heard.
 *
 * This guard returns true only when verse_start=1 is EXPLICITLY spoken:
 *   - The digit "1" appears after the chapter number in the text, OR
 *   - The word "one" appears after the chapter number, OR
 *   - A colon-notation ":1" is present (e.g. "Genesis 2:1")
 *
 * For verse_start > 1 the guard always returns true (no ambiguity).
 * For the FINAL transcript path this guard is NOT applied — defaults are fine there.
 */
function hasExplicitVerse(text: string, _verseStart: number): boolean {
  // QC59b strict mode: the partial scanner must NEVER project unless a verse
  // number is explicitly present in the raw transcript text.
  // This applies to ALL verses — there are no defaults or fallbacks on partials.
  // The final/EOT path is unaffected (this function is only called from processPartial).
  const t = text.toLowerCase();

  // Colon notation: "genesis 2:8" / "john 3:16"
  if (/:\d+\b/.test(t)) return true;

  // "verse N" / "verse one" / "verse twenty" etc.
  if (/\bverse\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b/.test(t)) return true;

  // "v. N" / "v N"
  if (/\bv\.?\s+\d+\b/.test(t)) return true;

  // Compact spoken: chapter number followed by a space and a digit
  // e.g. "genesis chapter 2 8" / "matthew chapter 5 3"
  if (/\bchapter\s+\d+\s+\d+\b/.test(t)) return true;

  // Space-separated compact: "john 3 16" / "genesis 2 8"
  // Must have book + two distinct numbers
  if (/\b\d+\s+\d+\b/.test(t)) return true;

  // No explicit verse found — suppress partial projection
  return false;
}

/**
 * Build a stable dedup key from a command's arguments.
 * Keyed on book+chapter+verse_start so that:
 *   - Same verse projected twice → dedup fires
 *   - Different verses → never blocked
 *   - Navigation/version commands → use full JSON (unchanged behaviour)
 */
function buildDedupKey(cmd: any, context?: any): string {
  if (cmd.name === "project_bible_reference") {
    const { book, chapter, verse_start } = cmd.arguments;
    return `${cmd.name}:${book}:${chapter}:${verse_start ?? 1}`;
  }
  if (cmd.name === "navigate_bible") {
    return `${JSON.stringify(cmd.arguments)}@${context?.book || ""}:${context?.chapter || ""}:${context?.verseStart || ""}`;
  }
  return `${cmd.name}:${JSON.stringify(cmd.arguments)}`;
}

function isDeterministicNavigation(cmd: any): boolean {
  if (cmd?.name !== "navigate_bible") return false;
  const { direction, scope, chapter, verse } = cmd.arguments || {};
  if (!['next', 'prev', 'goto'].includes(direction)) return false;
  if (!['verse', 'chapter', 'chapter_verse'].includes(scope)) return false;
  if (direction === 'goto' && scope === 'verse') return Number(verse) > 0;
  if (direction === 'goto' && scope === 'chapter_verse') {
    return Number(chapter) > 0 && Number(verse) > 0;
  }
  return direction !== 'goto';
}

/** Reads the JWT passed as `?token=` on the socket URL. Returns the user id or null. */
function authenticateSocket(req: IncomingMessage): string | null {
  try {
    const token = new URL(req.url ?? "", "http://localhost").searchParams.get("token");
    if (!token) return null;
    const decoded = jwt.verify(token, getJwtSecret()) as { id?: string };
    return decoded?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Browsers always send Origin, so a hostile page cannot stream on our Deepgram
 * bill even if it gets hold of a token. A request without an Origin header is
 * not from a browser, and is allowed through on its JWT alone: that is the only
 * way a future native client could connect, and such a client must already hold
 * a valid token to get this far. Every client today is the web app.
 */
function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  return getAllowedOrigins().includes(origin);
}

// ── Cost controls ────────────────────────────────────────────────────────────
// Deepgram bills the wall-clock duration of the audio streamed to it, not the
// speech inside it. A microphone left open in an empty room after a service
// therefore bills until the machine sleeps. These limits stop that:
//
//   - the silence gate suspends the upstream connection after a stretch of
//     sub-threshold audio, and resumes it the moment someone speaks again;
//   - the session ceiling closes a socket nobody ever ended.
//
// The thresholds are env-tunable so they can be adjusted without a deploy.

/** RMS of a 16-bit PCM frame below which audio counts as silence. Speech sits well above 1000. */
const SPEECH_RMS_THRESHOLD = Number(process.env.HFB_SPEECH_RMS ?? 400);
/** Continuous silence after which the Deepgram connection is suspended. */
const IDLE_SUSPEND_MS = Number(process.env.HFB_IDLE_SUSPEND_MS ?? 90_000);
/** Hard ceiling on a single streaming session. */
const MAX_SESSION_MS = Number(process.env.HFB_MAX_SESSION_MS ?? 4 * 60 * 60 * 1000);
/** Frames of sub-threshold audio kept back so a resume does not clip the first word. */
const PREROLL_CHUNKS = 10;

/** RMS of a little-endian 16-bit PCM buffer. */
function frameRms(data: Buffer): number {
  const sampleCount = Math.floor(data.length / 2);
  if (sampleCount === 0) return 0;
  let sumSquares = 0;
  for (let offset = 0; offset + 1 < data.length; offset += 2) {
    const sample = data.readInt16LE(offset);
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / sampleCount);
}

/**
 * Records a low-hours notice against the account that owns this church.
 *
 * Fire-and-forget: metering and enforcement must never wait on, or fail
 * because of, a notification.
 */
async function notifyLowHours(
  guard: AllowanceGuard | null,
  remainingHours: number,
): Promise<void> {
  if (!guard) return;
  try {
    const { Organization } = await import("../organization/organization.model.js");
    const { Account } = await import("../organization/account.model.js");
    const { notifyHoursLow } = await import("../billing/billing.notify.js");
    const { hourUsage } = await import("../organization/account.service.js");

    const church = await Organization.findById(guard.organizationId).select("accountId name").lean();
    if (!church?.accountId) return;
    const account = await Account.findById(church.accountId);
    if (!account) return;
    // Asked for, not assumed: `hourUsage` is what decides whether this church
    // is counted over a calendar month or its trial window, and the email
    // says different things about waiting in each case. The claim that stops
    // one email per session is keyed on it too.
    const usage = await hourUsage(account, guard.organizationId);
    await notifyHoursLow(account, church.name, remainingHours, {
      organizationId: String(guard.organizationId),
      period: usage.period,
      allowanceHours: guard.allowanceHours,
    });
  } catch (error) {
    console.error("[Usage] Could not record a low-hours notice:", error);
  }
}

/**
 * Tells the owner their church was turned away before it started.
 *
 * Fire-and-forget, and deliberately NOT awaited by the refusal path: the
 * socket must send its reason and close whatever a notification does. A
 * church that cannot start is already waiting at a microphone.
 */
async function notifyRefused(
  organizationId: string | { toString(): string },
  churchName: string,
  allowanceHours: number,
  period: string,
): Promise<void> {
  const orgId = String(organizationId);
  try {
    const { Organization } = await import("../organization/organization.model.js");
    const { Account } = await import("../organization/account.model.js");
    const { notifyHoursExhausted } = await import("../billing/billing.notify.js");

    const church = await Organization.findById(orgId).select("accountId").lean();
    if (!church?.accountId) return;
    const account = await Account.findById(church.accountId);
    if (!account) return;
    // The period comes from the allowance the caller already read, so this
    // does not ask the database a second time for something just computed.
    await notifyHoursExhausted(account, churchName, {
      organizationId: orgId,
      period,
      allowanceHours,
    });
  } catch (error) {
    console.error("[Usage] Could not record a refusal notice:", error);
  }
}

/**
 * Tells the owner a church has run out while the service is still running.
 *
 * Separate from the low-hours notice: that one is a warning with time to
 * spare, this one is happening now, and only owners who switched the buffer on
 * receive it.
 */
async function notifyBuffer(guard: AllowanceGuard | null, graceMinutes: number): Promise<void> {
  if (!guard) return;
  try {
    const { Organization } = await import("../organization/organization.model.js");
    const { Account } = await import("../organization/account.model.js");
    const { notifyBufferPrompt } = await import("../billing/billing.notify.js");

    const church = await Organization.findById(guard.organizationId).select("accountId name").lean();
    if (!church?.accountId) return;
    const account = await Account.findById(church.accountId);
    if (!account) return;
    await notifyBufferPrompt(account, church.name, graceMinutes);
  } catch (error) {
    console.error("[Usage] Could not send the buffer prompt:", error);
  }
}

/**
 * Warns when a network is running many services at once.
 *
 * Checked as a session STARTS, counting the sessions still open across the
 * account. Nothing is throttled by this — concurrency has no limit in the
 * plan — but a production lead watching thirty branches wants to know while
 * the services are live, not from a chart on Monday.
 *
 * Announced at most once an hour per account, so a network whose branches all
 * come online within a few minutes of each other gets one notice, not thirty.
 */
const peakAnnouncedAt = new Map<string, number>();
const PEAK_QUIET_MS = 60 * 60 * 1000;

async function notifyPeakIfBusy(organizationId: string | null): Promise<void> {
  if (!organizationId) return;
  try {
    const { Organization } = await import("../organization/organization.model.js");
    const { Account } = await import("../organization/account.model.js");
    const { TranscriptionSession } = await import("../usage/usage.model.js");
    const { notifyStreamPeak } = await import("../billing/billing.notify.js");

    const church = await Organization.findById(organizationId).select("accountId").lean();
    if (!church?.accountId) return;
    const accountKey = String(church.accountId);

    const last = peakAnnouncedAt.get(accountKey) ?? 0;
    if (Date.now() - last < PEAK_QUIET_MS) return;

    const siblings = await Organization.find({ accountId: church.accountId }).select("_id").lean();
    const ceiling = siblings.length;
    // One church cannot saturate anything; the warning is a network concern.
    if (ceiling < 2) return;

    const live = await TranscriptionSession.countDocuments({
      organizationId: { $in: siblings.map((s) => s._id) },
      endedAt: { $exists: false },
    });

    // The same 80% the usage tile turns amber at, so the screen and the notice
    // agree about what "approaching the limit" means.
    if (live < Math.ceil(ceiling * 0.8)) return;

    const account = await Account.findById(church.accountId);
    if (!account) return;
    peakAnnouncedAt.set(accountKey, Date.now());
    await notifyStreamPeak(account, live, ceiling);
  } catch (error) {
    console.error("[Usage] Could not check the stream peak:", error);
  }
}

export function setupAudioSocket(server: Server) {
  const wss = new WebSocketServer({ server, path: "/api/bible/audio-stream" });

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const sessionStart = Date.now();
    const T = () => `+${Date.now() - sessionStart}ms`;
    console.log(`[AudioSocket] Client connected to live audio stream`);

    // Every stream costs money, so a socket must prove who it belongs to before
    // a single frame reaches Deepgram. This was previously advisory: the token
    // was read only to decide whether to record the sermon, and a socket with no
    // token transcribed normally.
    if (!isAllowedOrigin(req)) {
      console.warn(`[AudioSocket] Rejected: origin not allowed (${req.headers.origin})`);
      ws.close(4403, "Origin not allowed");
      return;
    }
    const userId = authenticateSocket(req);
    if (!userId) {
      console.warn("[AudioSocket] Rejected: missing or invalid token");
      ws.close(4401, "Authentication required");
      return;
    }

    // Sermon capture saves the final transcript so a manuscript can be made
    // after the service. SERMON_CAPTURE=off disables it (latency A/B testing).
    const captureEnabled = process.env.SERMON_CAPTURE !== "off";
    const sermonRecorder = captureEnabled ? new SermonRecorder(userId) : null;
    console.log(
      `[AudioSocket] Authenticated user ${userId}; sermon capture ${sermonRecorder ? "on" : "OFF (SERMON_CAPTURE=off)"}`
    );

    // Shadow metering: record what this session consumes, against the church it
    // belongs to. Nothing is enforced yet — the point is to learn what a church
    // actually uses, which is the number the allowance has to be set from.
    // Attribution is best-effort: a session whose church cannot be resolved is
    // still recorded against the user, because losing the measurement would be
    // worse than an unattributed row.
    //
    // Resolving the church is a database round trip, so audio can arrive before
    // the recorder exists. Those bytes are held and handed over on start rather
    // than dropped, since the opening seconds of a service are real usage.
    let usageRecorder: UsageRecorder | null = null;
    let pendingForwardedBytes = 0;
    let pendingSuspendedMs = 0;

    // Enforcement rides on the metering path rather than running beside it, so
    // the two cannot disagree about how much a church has used. A guard only
    // exists once the church is resolved; until then, and whenever the church
    // cannot be resolved at all, audio flows. Failing open is deliberate: an
    // attribution gap is a reporting problem, and taking a live service off
    // the air over one would be the worse failure by a long way.
    let guard: AllowanceGuard | null = null;
    const meterForwarded = (byteLength: number) => {
      if (usageRecorder) usageRecorder.recordForwarded(byteLength);
      else pendingForwardedBytes += byteLength;
      if (guard) applyAllowance(guard.consume(byteLength / BYTES_PER_SECOND));
    };

    /**
     * Acts on the guard's verdict: say something, or stop.
     *
     * Nothing here ends a stream silently. By the time a session is stopped it
     * has already been told it was low, and told again that it had run out and
     * was inside a grace window.
     */
    const applyAllowance = (verdict: ReturnType<AllowanceGuard["consume"]>) => {
      if (verdict.state === "ok") return;
      try {
        if (verdict.state === "warn") {
          ws.send(JSON.stringify({
            type: "allowance_warning",
            trialRun: guard?.isTrialRun ?? false,
            remainingHours: Number(verdict.remainingHours.toFixed(2)),
            message: `${guard?.churchName ?? "This church"} has ${verdict.remainingHours.toFixed(1)} hours left this month.`,
          }));
          // Also recorded as a notification, because the person who can buy
          // more hours is rarely the person at the desk during a service.
          void notifyLowHours(guard, verdict.remainingHours);
          return;
        }
        if (verdict.state === "grace") {
          ws.send(JSON.stringify({
            type: "allowance_exhausted",
            trialRun: guard?.isTrialRun ?? false,
            graceMinutes: verdict.graceMinutes,
            // A trial's hours are one budget for the whole run, so "this
            // month's" would be wrong for it in both words and meaning.
            message: guard?.isTrialRun
              ? `Your trial's hands-free Bible hours are used up. The service keeps running for ${verdict.graceMinutes} more minutes — upgrade or buy more hours to continue after that.`
              : `This month's hands-free Bible hours are used up. The service keeps running for ${verdict.graceMinutes} more minutes — buy more hours to continue after that.`,
          }));
          // The Emergency Sunday Buffer: the grace window is what keeps the
          // service on air, and this puts a top-up in the owner's hand while
          // it runs. Opt-in, and fire-and-forget.
          void notifyBuffer(guard, verdict.graceMinutes);
          return;
        }
        // state === "stop"
        ws.send(JSON.stringify({
          type: "allowance_stopped",
          trialRun: guard?.isTrialRun ?? false,
          message: guard?.isTrialRun
            ? "Your trial's hands-free Bible hours, and the grace period, are used up. Upgrade or buy more hours to start again."
            : "This month's hands-free Bible hours, and the grace period, are used up. Buy more hours to start again.",
        }));
      } catch {
        // The socket is going away anyway; a failed notice must not throw here.
      }
      if (verdict.state === "stop") {
        console.warn(`[AudioSocket] Allowance exhausted for ${guard?.churchName} — closing`);
        transcriptionService.stop();
        ws.close(4402, "Monthly hours used up");
      }
    };
    const meterSuspended = (ms: number) => {
      if (usageRecorder) usageRecorder.recordSuspended(ms);
      else pendingSuspendedMs += ms;
    };
    // A user on several churches has no implicit active one, so the client may
    // name which church is streaming via ?organizationId=. Membership is still
    // checked, so naming one is not a way to charge another church.
    const requestedOrgId = new URL(req.url ?? "", "http://localhost").searchParams.get(
      "organizationId",
    );
    void (async () => {
      try {
        // The church that can carry this session when the person belongs to several: not just
        // the one they happened to create last (see usage/voice-church.ts)
        const resolved = await chooseChurchForVoice(
          String(userId),
          requestedOrgId,
          await defaultVoiceChurchDeps(),
        );
        const organizationId = (resolved?.organization?._id as any) ?? null;

        // Refusing to START is where enforcement can be strict, because
        // nobody is mid-sentence yet. A church with nothing left is turned
        // away here with a reason it can act on, before a byte reaches
        // Deepgram's bill.
        if (organizationId) {
          const allowance = await allowanceForOrganization(organizationId);
          if (allowance) {
            const candidate = new AllowanceGuard(allowance);
            if (!candidate.canStart()) {
              console.warn(
                `[AudioSocket] Refused: ${allowance.churchName} has used ${allowance.usedHours.toFixed(2)} of ${allowance.allowanceHours} hours`,
              );
              try {
                ws.send(JSON.stringify({
                  type: "allowance_blocked",
                  allowanceHours: allowance.allowanceHours,
                  usedHours: allowance.usedHours,
                  // Lets the client say whether waiting would help. A trial's
                  // hours do not refill with the month, so the dialog must
                  // not offer that as a way out.
                  trialRun: allowance.period === "trial",
                  message: allowance.period === "trial"
                    ? `${allowance.churchName} has used all ${allowance.allowanceHours} hands-free Bible hours included with the trial. Upgrade or buy more hours to start again.`
                    : `${allowance.churchName} has used all ${allowance.allowanceHours} hands-free Bible hours for this month. Buy more hours to start again.`,
                }));
              } catch {}
              // Not awaited: the socket owes this church a reason and a
              // close, and neither may wait on a mailer. The notice is
              // claimed once per allowance period, so the retries that
              // follow a refusal do not become a run of identical emails.
              void notifyRefused(
                organizationId,
                allowance.churchName,
                allowance.allowanceHours,
                allowance.period,
              );
              ws.close(4402, "Monthly hours used up");
              return;
            }
            guard = candidate;
          }
        }

        // The sermon recorder was built before the church was known — it has
        // to exist from the first utterance — so it is told here. Same
        // resolution as the meter uses, so a sermon and the hours it consumed
        // are attributed to the same church or to neither.
        sermonRecorder?.setOrganization(organizationId ? String(organizationId) : null);

        const recorder = new UsageRecorder(String(userId), organizationId);
        await recorder.start();
        // After the session row exists, so this one is counted too.
        void notifyPeakIfBusy(organizationId ? String(organizationId) : null);
        // Audio that arrived while the church was being resolved still counts,
        // against the meter and against the guard alike.
        if (pendingForwardedBytes > 0) {
          recorder.recordForwarded(pendingForwardedBytes);
          if (guard) applyAllowance(guard.consume(pendingForwardedBytes / BYTES_PER_SECOND));
        }
        if (pendingSuspendedMs > 0) recorder.recordSuspended(pendingSuspendedMs);
        pendingForwardedBytes = 0;
        pendingSuspendedMs = 0;
        usageRecorder = recorder;
      } catch (error) {
        console.error("[Usage] Could not start metering for this session:", error);
      }
    })();

    // A session nobody ends bills until the machine sleeps.
    let ceilingReached = false;
    const sessionCeiling = setTimeout(() => {
      ceilingReached = true;
      console.warn(`[AudioSocket] Session ceiling of ${MAX_SESSION_MS}ms reached — closing`);
      try {
        ws.send(JSON.stringify({ type: "session_ended", reason: "max_duration" }));
      } catch {}
      ws.close(4408, "Session length limit reached");
    }, MAX_SESSION_MS);

    // ── Session state ──────────────────────────────────────────────────────
    const recentlyExecuted = new Map<string, number>();
    let currentPartialText = "";
    let currentContext: any = null;
    let strictMode = false;
    let activeVersion = "kjv";
    let traceId: string | null = null;
    let clientClickAt: number | null = null;
    let projectionSequence = 0;
    let utteranceSequence = 0;
    let utteranceOpen = false;
    let commandQueue: Promise<void> = Promise.resolve();
    const executedOccurrences = new Map<string, number>();
    const interimOccurrences = new Map<string, { count: number; lastSeenAt: number }>();

    // ── QUOTE MODE (trial) ────────────────────────────────────────────────
    // When the client toggles the HFB sub-mode to "quote", every partial is
    // also run through the KJV shingle index and the best candidate is sent
    // as a `verse_suggestion`. The client decides what to show; the server
    // never projects from this path. Remove this block + the two call sites
    // below to drop the feature.
    let quoteModeEnabled = false;
    let quoteSequence = 0;
    let quoteLastRunAt = 0;
    /** Words from finalised utterances so a quote split across a pause still resolves. */
    let quoteRecentWords: string[] = [];
    const QUOTE_WINDOW_WORDS = 20;
    const QUOTE_HISTORY_WORDS = 40;
    const QUOTE_THROTTLE_MS = 200;

    const runQuoteMatch = (partialText: string, force = false) => {
      if (!quoteModeEnabled || !kjvQuoteIndex.isReady) return;
      const now = Date.now();
      if (!force && now - quoteLastRunAt < QUOTE_THROTTLE_MS) return;
      quoteLastRunAt = now;

      const partialWords = normalizeQuoteText(partialText);
      const words = [...quoteRecentWords, ...partialWords].slice(-QUOTE_WINDOW_WORDS);
      const candidate = kjvQuoteIndex.match(words);
      if (!candidate) return;

      quoteSequence += 1;
      ws.send(JSON.stringify({
        type: "verse_suggestion",
        seq: quoteSequence,
        matchedVersion: "kjv",
        candidate,
        serverDetectedAt: now,
      }));
    };

    const commitQuoteWords = (finalText: string) => {
      if (!quoteModeEnabled) return;
      quoteRecentWords = [...quoteRecentWords, ...normalizeQuoteText(finalText)].slice(-QUOTE_HISTORY_WORDS);
    };

    // ── CONTEXTUAL MODE ───────────────────────────────────────────────────
    //
    // The second engine. Quote mode asks "is he READING this verse" from word
    // overlap; this asks "what is relevant to what he is DISCUSSING" from
    // meaning, and answers far less often. A separate message type, because
    // the client must be able to tell them apart: a verbatim pill says "he is
    // reading this", a contextual one only says "related", and an operator who
    // cannot see which is which will trust neither.
    //
    // A SWITCH INSIDE QUOTE MODE, so both engines hear the same speech and
    // either or both may answer. They were exclusive modes until 2026-12-29,
    // which made the operator guess whether the preacher was about to quote.
    //
    // NOTHING HERE PROJECTS. It sends candidates; the operator confirms one,
    // and confirmation goes down the same path a confirmed quote takes.
    let contextualModeEnabled = false;
    let contextualEngine: ThematicEngine | null = null;
    let contextualSequence = 0;
    /** What was last sent, so the panel is not told the same thing twice. */
    let contextualLastSent = "";
    /** Last progress state sent, so an unchanged one is not resent. */
    let contextualLastProgress = "";

    /**
     * Feed one FINALISED segment of speech to the engine.
     *
     * Finals only, unlike quote mode. A partial is a few words of a sentence,
     * and this engine reasons over roughly a minute of speech: a partial would
     * add cost without changing the answer, and its words may still change.
     *
     * Deliberately not awaited. An evaluation is an embedding plus a scan of
     * 31,103 vectors, and the audio socket must never wait on it. Re-entry is
     * safe without a lock: `observeUtterance` resets its stride counter before
     * it awaits, so an utterance arriving mid-search returns the current set
     * instead of starting a second one.
     */
    const runContextual = (finalText: string) => {
      const engine = contextualEngine;
      if (!contextualModeEnabled || !engine) return;
      // Counted before the call so the log can say whether THIS utterance
      // crossed a stride or merely accumulated. Without it the engine is
      // completely silent about its own progress, and the first live test
      // could not tell "not enough speech yet" from "not wired up".
      const scoredBefore = engine.evaluations;
      void engine
        .observeUtterance(finalText)
        .then((suggestions) => {
          if (engine.evaluations > scoredBefore) {
            console.log(
              `[Contextual] window ${engine.evaluations} scored; ` +
                `${engine.tracked} verses building evidence; ` +
                `${suggestions.length} ready to show` +
                `${engine.evaluations < 3 ? " (needs 3 windows before anything can surface)" : ""}`,
            );
          }
          // The operator may have left the mode while this was in flight.
          if (!contextualModeEnabled || contextualEngine !== engine) return;
          // Progress BEFORE suggestions, and on its own message type.
          //
          // It must not ride on `thematic_suggestions`: that message drives the
          // panel's minimum dwell, and a progress tick arriving every stride
          // would churn it. The two answer different questions -- what to show,
          // and whether anything is happening at all.
          //
          // Sent on change only. Between strides nothing has moved, and a
          // panel that re-renders on an unchanged state is just noise on the
          // wire.
          const progress = engine.progress;
          const progressKey = `${progress.forming}/${progress.needed}:${progress.reciting}`;
          if (progressKey !== contextualLastProgress) {
            contextualLastProgress = progressKey;
            ws.send(JSON.stringify({ type: "thematic_progress", ...progress }));
          }

          // Confidence is part of the key: the same verses re-scored for a new
          // theme is a change the operator should see.
          const key = suggestions
            .map((s) => `${s.book} ${s.chapter}:${s.verse}=${s.confidence}`)
            .join("|");
          // Send a change, including a change to nothing -- otherwise the
          // panel keeps showing a theme the preacher has left. Resending an
          // unchanged set every stride would restart its fade.
          if (key === contextualLastSent) return;
          contextualLastSent = key;
          contextualSequence += 1;
          ws.send(JSON.stringify({
            type: "thematic_suggestions",
            seq: contextualSequence,
            matchedVersion: "kjv",
            theme: engine.theme,
            suggestions: suggestions.map((s) => ({
              book: s.book,
              chapter: s.chapter,
              verse: s.verse,
              text: s.text,
              windowsHeld: s.windowsHeld,
              heldMs: s.heldMs,
              confidence: s.confidence,
            })),
            serverDetectedAt: Date.now(),
          }));
        })
        .catch((err) => console.error("[AudioSocket] Contextual suggestion failed", err));
    };

    // Occurrence tracking handles partial/final replay for the whole utterance.
    // These short guards only collapse duplicate transport events; navigation
    // includes its starting context so legitimate consecutive commands remain valid.
    const REFERENCE_DEDUP_WINDOW_MS = 1500;
    const NAVIGATION_DEDUP_WINDOW_MS = 650;
    const EXECUTED_OCCURRENCE_TTL_MS = 10000;
    const INTERIM_HIGH_CONFIDENCE = 0.85;
    const hasStrictCommandCue = (text: string) =>
      /\b(?:bible|show(?:\s+me)?|project|display|open|turn\s+to|go\s+to|take\s+me\s+to|look\s+(?:at|to)|let'?s\s+(?:see|read|look)|let\s+us\s+see|can\s+we\s+see|read(?:\s+from)?|in|opening|reading|from|scripture|verse|chapter)\b/i.test(text);

    // Predictive accumulator — tracks in-progress reference assembly
    let partialState: PartialReferenceState = {
      book: null,
      chapter: null,
      verse: null,
      verseEnd: null,
      lastPartialText: "",
      bookDetectedAt: 0,
    };

    // Reset the partial accumulator (called on final/EOT)
    const resetPartialState = () => {
      partialState = {
        book: null,
        chapter: null,
        verse: null,
        verseEnd: null,
        lastPartialText: "",
        bookDetectedAt: 0,
      };
    };

    const resetUtteranceTracking = () => {
      interimOccurrences.clear();
      resetPartialState();
      // Clean up stale executed occurrences older than TTL
      const now = Date.now();
      for (const [key, at] of executedOccurrences) {
        if (now - at > EXECUTED_OCCURRENCE_TTL_MS) executedOccurrences.delete(key);
      }
    };

    // ── Deepgram service ───────────────────────────────────────────────────
    const transcriptionService = new DeepgramTranscriptionService();

    transcriptionService.on("connecting", () =>
      ws.send(JSON.stringify({ type: "connection_status", status: "connecting" }))
    );
    transcriptionService.on("connected", () =>
      ws.send(JSON.stringify({ type: "connection_status", status: "connected" }))
    );
    transcriptionService.on("disconnected", () =>
      ws.send(JSON.stringify({ type: "connection_status", status: "disconnected" }))
    );

    transcriptionService.connect();
    if (sermonRecorder) {
      transcriptionService.on("utterance_final", (text: string) => sermonRecorder.addUtterance(text));
    }
    // CONTEXTUAL MODE takes each segment as Deepgram settles it, rather than the
    // whole utterance sermon capture waits for. An utterance ends only at a
    // pause, so a preacher who does not pause got no suggestions until he did,
    // and a missed `speech_final` silenced the engine altogether. The words are
    // the same, in the same order, and the engine counts words, not calls.
    //
    // NOT the "final" event: that carries only the last 24 words of an
    // utterance, windowed for command parsing, and drops the opening.
    transcriptionService.on("segment_final", (text: string) => runContextual(text));
    transcriptionService.on("speech_started", () => {
      // A new VAD turn gets a fresh occurrence namespace. Final/EOT callbacks
      // from the previous turn remain harmless because they retain their seen
      // occurrences until this explicit new-speech boundary.
      currentPartialText = "";
      if (!utteranceOpen) {
        utteranceSequence += 1;
        utteranceOpen = true;
        resetUtteranceTracking();
      }
    });

    // ── Command execution ──────────────────────────────────────────────────
    const executeCommand = async (cmd: any, source: string) => {
      // Transport-level duplicate guard. Per-utterance occurrence tracking is
      // the primary replay protection and does not expire while text is active.
      const contextBeforeCommand = currentContext ? { ...currentContext } : null;
      const refKey = buildDedupKey(cmd, contextBeforeCommand);
      const now = Date.now();
      const lastExecutionTime = recentlyExecuted.get(refKey) || 0;
      const dedupWindow = cmd.name === "navigate_bible"
        ? NAVIGATION_DEDUP_WINDOW_MS
        : REFERENCE_DEDUP_WINDOW_MS;

      if (lastExecutionTime && now - lastExecutionTime < dedupWindow) {
        console.log(`[AudioSocket] Dedup skip [${source}]: ${refKey} (${now - lastExecutionTime}ms ago)`);
        return;
      }

      recentlyExecuted.set(refKey, now);
      for (const [key, executedAt] of recentlyExecuted) {
        if (now - executedAt >= REFERENCE_DEDUP_WINDOW_MS) recentlyExecuted.delete(key);
      }

      const executionStartedAt = Date.now();
      const conf = cmd._confidence != null ? ` [conf: ${cmd._confidence.toFixed(2)}]` : "";
      console.log(`[AudioSocket][${T()}] EXECUTE [${source}]${conf}: ${cmd.name}`, cmd.arguments);

      if (cmd.name === "project_bible_reference") {
        const { book, chapter, verse_start, verse_end, version } = cmd.arguments;
        const result = await BibleService.searchBible({
          book,
          chapter,
          verseStart: verse_start,
          verseEnd: verse_end,
          version: version?.toLowerCase() || activeVersion,
        });

        if (result) {
          console.log(`[AudioSocket][${T()}] BIBLE_MATCH SENT: ${result.book} ${result.chapter}:${result.verses?.[0]?.verse}`);
          ws.send(JSON.stringify({
            type: "bible_match",
            result,
            commandType: "lookup",
            projectionSequence: ++projectionSequence,
            telemetry: {
              source,
              traceId,
              clientClickAt,
              commandStartedAt: executionStartedAt,
              serverResolvedAt: Date.now(),
              serverLookupMs: Date.now() - executionStartedAt,
            },
          }));
          currentContext = {
            book: result.book,
            chapter: result.chapter,
            verseStart: result.verses[0].verse,
          };
          transcriptionService.setContext(currentContext);
        }

      } else if (cmd.name === "navigate_bible") {
        const {
          direction,
          scope,
          chapter: targetChapter,
          verse: targetVerse,
        } = cmd.arguments;

        // Keep navigation authoritative on this socket so consecutive commands
        // see the context produced by the immediately preceding command.
        if (currentContext?.book) {
          let chapter = currentContext.chapter;
          let verse = currentContext.verseStart;
          let result = null;
          if (direction === "goto" && scope === "chapter_verse") {
            chapter = Number(targetChapter);
            verse = Number(targetVerse);
          } else if (direction === "goto" && scope === "verse") {
            verse = Number(targetVerse);
          } else if (scope === "chapter") {
            chapter = Math.max(1, chapter + (direction === "next" ? 1 : -1));
            verse = 1;
          } else if (scope === "verse") {
            result = await BibleService.navigateAdjacentVerse({
              book: currentContext.book,
              chapter,
              verseStart: verse,
              version: activeVersion as any,
            }, direction === "next" ? "next" : "previous");
          }

          if (!result && scope !== "verse") {
            result = await BibleService.searchBible({
              book: currentContext.book, chapter, verseStart: verse,
              version: activeVersion as any,
            });
          }

          if (result?.verses?.length) {
            const commandType = direction === "goto" && scope === "chapter_verse"
              ? "jump_to_chapter_verse"
              : direction === "goto" && scope === "verse"
                ? "jump_to_verse"
                : scope === "chapter" ? "chapter_change" : "verse_change";
            ws.send(JSON.stringify({
              type: "bible_match",
              result,
              commandType,
              turnSequence: cmd._turnSequence || utteranceSequence,
              projectionSequence: ++projectionSequence,
              serverDetectedAt: Date.now(),
              telemetry: {
                source,
                traceId,
                clientClickAt,
                commandStartedAt: executionStartedAt,
                serverResolvedAt: Date.now(),
                serverLookupMs: Date.now() - executionStartedAt,
              },
            }));
            currentContext = {
              book: result.book,
              chapter: result.chapter,
              verseStart: result.verses[0].verse,
            };
            transcriptionService.setContext(currentContext);
            console.log(
              `[AudioSocket][${T()}] NAV SENT: ${result.book} ${result.chapter}:${result.verses[0].verse}`,
            );
            return;
          }
        }
        // QC63: Map internal direction names to client-expected values.
        // Server uses "prev"; client onNavigation callback expects "previous".
        // Server uses "goto"; client expects commandType="jump_to_verse" + targetVerse.
        let commandType: string;
        let clientDirection: "next" | "previous" | undefined;

        if (direction === "goto" && scope === "chapter_verse") {
          commandType = "jump_to_chapter_verse";
          clientDirection = undefined;
        } else if (direction === "goto" && scope === "verse") {
          commandType = "jump_to_verse";
          clientDirection = undefined;
        } else if (scope === "chapter") {
          commandType = "chapter_change";
          clientDirection = direction === "next" ? "next" : "previous";
        } else {
          commandType = "verse_change";
          clientDirection = direction === "next" ? "next" : "previous";
        }

        ws.send(JSON.stringify({
          type: "navigation",
          commandType,
          direction: clientDirection,
          turnSequence: cmd._turnSequence || utteranceSequence,
          ...(targetChapter !== undefined ? { targetChapter } : {}),
          ...(targetVerse !== undefined ? { targetVerse } : {}),
          serverTimestamp: Date.now(),
        }));

      } else if (cmd.name === "switch_bible_version") {
        activeVersion = cmd.arguments.version.toLowerCase();
        ws.send(JSON.stringify({
          type: "version_change",
          requestedVersion: activeVersion,
        }));
      }
    };

    const enqueueCommand = (cmd: any, source: string) => {
      const scheduled = commandQueue.then(() => executeCommand(cmd, source));
      commandQueue = scheduled.catch((error) => {
        console.error(`[AudioSocket] Command queue failure [${source}]`, error);
      });
      return scheduled;
    };

    const commandOccurrenceEntries = (commands: any[], turnSequence: number) => {
      const counts = new Map<string, number>();
      return commands.map((command) => {
        const base = `${command.name}:${JSON.stringify(command.arguments)}`;
        const occurrence = (counts.get(base) || 0) + 1;
        counts.set(base, occurrence);
        return { command, occurrenceKey: `${turnSequence}:${base}#${occurrence}` };
      });
    };

    const executeTranscriptCommands = async (
      text: string,
      source: string,
      confidence: number,
      isFinal: boolean,
      turnSequence = utteranceSequence,
    ) => {
      const commands = FastBibleParser.scanForCommands(text);
      if (!commands.length) return false;

      const occurrenceEntries = commandOccurrenceEntries(commands, turnSequence);

      // 1. Identify all explicit book references in this transcript
      const bookReferences = occurrenceEntries.filter(
        (e) => e.command.name === "project_bible_reference" && e.command.arguments?.book,
      );

      // Book Transition Flush: If multiple distinct books are present in the text (e.g. "Genesis 10:2 ... John 3:16"):
      // Flush out all prior books so the stream strictly maintains the state of the latest active book.
      let filteredEntries = occurrenceEntries;
      if (bookReferences.length > 1) {
        const lastBookRef = bookReferences[bookReferences.length - 1];
        const activeBook = lastBookRef.command.arguments.book;
        const lastBookIndex = occurrenceEntries.indexOf(lastBookRef);
        // Retain only entries from the latest book onwards
        filteredEntries = occurrenceEntries.slice(lastBookIndex);
        partialState.book = activeBook;
      } else if (bookReferences.length === 1) {
        partialState.book = bookReferences[0].command.arguments.book;
      }

      // On streaming interims (!isFinal), only execute the active tail command within the active book
      const targetEntries = isFinal
        ? filteredEntries
        : [filteredEntries[filteredEntries.length - 1]];

      let acceptedAny = false;
      const now = Date.now();
      for (const { command, occurrenceKey } of targetEntries) {
        const lastExecuted = executedOccurrences.get(occurrenceKey);
        if (lastExecuted && now - lastExecuted < EXECUTED_OCCURRENCE_TTL_MS) continue;

        if (!isFinal) {
          // Rule 1: A book reference MUST have an explicit verse on interim
          if (
            command.name === "project_bible_reference" &&
            !hasExplicitVerse(text, command.arguments?.verse_start ?? 1)
          ) {
            continue;
          }
          // Rule 2: Chapter-only navigation ("next chapter", "chapter 3") is suppressed on interim
          if (
            command.name === "navigate_bible" &&
            command.arguments?.scope === "chapter"
          ) {
            continue;
          }
        }

        if (
          strictMode &&
          command.name === "project_bible_reference" &&
          !hasStrictCommandCue(text)
        ) continue;

        const previous = interimOccurrences.get(occurrenceKey);
        const stableCount = previous && now - previous.lastSeenAt < 1500
          ? previous.count + 1
          : 1;
        interimOccurrences.set(occurrenceKey, { count: stableCount, lastSeenAt: now });

        if (!isFinal) {
          const isNavigation = command.name === "navigate_bible";
          const structurallyCompleteReference =
            command.name === "project_bible_reference" && command._confidence >= 0.88;
          // All navigation commands (goto verse, relative next/prev, chapter navigation)
          // and references can execute promptly on streaming interims when confidence is verified:
          // - High confidence (>= 0.85) -> 1 interim frame (~120ms latency).
          // - Moderate confidence (>= 0.65) -> 2 consecutive matching frames.
          // - Low confidence (< 0.65) -> waits for End-of-Turn / final.
          const requiredResults = isNavigation
            ? (confidence >= INTERIM_HIGH_CONFIDENCE ? 1 : confidence >= 0.65 ? 2 : Infinity)
            : confidence >= INTERIM_HIGH_CONFIDENCE
            ? 1
            : confidence >= 0.5 && structurallyCompleteReference
              ? 2
              : Infinity;
          if (stableCount < requiredResults) continue;
        }

        executedOccurrences.set(occurrenceKey, now);
        acceptedAny = true;
        await enqueueCommand(command, source);
      }
      return acceptedAny;
    };

    // ── Predictive accumulator ─────────────────────────────────────────────
    /**
     * Called on every partial_raw event. Implements the progressive detection:
     *   1. Try to parse a FULL reference immediately (highest priority)
     *   2. If not found, check if we have a partial state to update:
     *      - No state: scan for book-only → set state.book
     *      - Has book: scan for book+chapter → set state.chapter
     *      - Has book+chapter: scan for full ref again (verse may have just arrived)
     *   3. Notify UI of progressive state changes
     */
    const processPartial = async (
      text: string,
      confidence: number,
      displayText = text,
    ) => {
      // Some providers deliver the first transcript result before their VAD
      // SpeechStarted event. Open the turn here as a fallback so partial and
      // final command occurrences retain one stable namespace.
      if (!utteranceOpen) {
        utteranceSequence += 1;
        utteranceOpen = true;
        resetUtteranceTracking();
      }
      // Scan for any Bible references in partial text to provide live UI highlighting metadata
      const scannedCmds = FastBibleParser.scanForCommands(text);
      const detectedReferences = scannedCmds
        .filter((c) => c.name === "project_bible_reference")
        .map((c) => ({
          book: c.arguments.book,
          chapter: c.arguments.chapter,
          verse: c.arguments.verse_start,
          formatted: `${c.arguments.book} ${c.arguments.chapter}:${c.arguments.verse_start}`,
          start: c._start,
          end: c._end,
        }));

      // Always send live transcript to UI with detected references
      ws.send(JSON.stringify({
        type: "transcript_partial",
        text: displayText,
        confidence,
        detectedReferences,
        serverReceivedAt: Date.now(),
      }));

      runQuoteMatch(text); // QUOTE MODE (trial)

      const ENABLE_SERVER_COMMANDS = process.env.ENABLE_SERVER_BIBLE_COMMANDS === "true";

      if (ENABLE_SERVER_COMMANDS) {
        const versionCommand = FastBibleParser.parse(text);
        if (versionCommand?.name === "switch_bible_version") {
          const occurrenceKey = `${utteranceSequence}:${versionCommand.name}:${JSON.stringify(versionCommand.arguments)}#1`;
          if (!executedOccurrences.has(occurrenceKey) && confidence >= 0.5) {
            executedOccurrences.set(occurrenceKey, Date.now());
            await enqueueCommand(versionCommand, "Partial");
          }
        }

        if (await executeTranscriptCommands(text, "Partial", confidence, false)) {
          resetPartialState();
          return;
        }

        // ── Step 2: Progressive accumulation ──────────────────────────────
        const stage = FastBibleParser.parseStage(text);

        if (!stage) {
          // No book detected yet — if we had a state older than 5s, reset it
          if (partialState.book && Date.now() - partialState.bookDetectedAt > 5000) {
            resetPartialState();
          }
          return;
        }

        if (stage.type === "book_only") {
          // New book detected — start or update accumulator
          if (partialState.book !== stage.book) {
            console.log(`[AudioSocket] Predictive: book detected → "${stage.book}"`);
            partialState.book = stage.book;
            partialState.chapter = null;
            partialState.verse = null;
            partialState.bookDetectedAt = Date.now();
            // Notify UI that a book has been detected (for visual feedback)
            ws.send(JSON.stringify({ type: "book_detected", book: stage.book }));
          }

        } else if (stage.type === "book_chapter" && stage.book && stage.chapter) {
          // Book + chapter detected — update accumulator
          if (partialState.book !== stage.book || partialState.chapter !== stage.chapter) {
            console.log(`[AudioSocket] Predictive: book+chapter → "${stage.book} ${stage.chapter}"`);
            partialState.book = stage.book;
            partialState.chapter = stage.chapter;
            partialState.verse = null;
            if (!partialState.bookDetectedAt) partialState.bookDetectedAt = Date.now();
            ws.send(JSON.stringify({
              type: "reference_stage",
              stage: "book_chapter",
              book: stage.book,
              chapter: stage.chapter,
              serverDetectedAt: Date.now(),
            }));
          }
        }
      }
    };

    // ── Tier 1: Partial (streaming, mid-sentence) ──────────────────────────
    transcriptionService.on("partial_raw", async (
      recognitionText: string,
      confidence: number,
      displayText?: string,
    ) => {
      currentPartialText = recognitionText;
      console.log(
        `[AudioSocket][${T()}] PARTIAL [conf:${confidence?.toFixed(2)}]: "${recognitionText.slice(0,80)}"`,
        {
          traceId,
          clickToPartialMs: clientClickAt ? Date.now() - clientClickAt : undefined,
        },
      );
      await processPartial(
        recognitionText,
        confidence,
        displayText || recognitionText,
      );
    });

    // ── Tier 2: End-of-turn flush ──────────────────────────────────────────
    const handleEOT = async (label: string) => {
      const textToFlush = currentPartialText;
      const turnSequence = utteranceSequence;
      // Seal the turn before awaiting lookup/projection. A new SpeechStarted
      // event can now open its own namespace while this handler finishes.
      utteranceOpen = false;
      if (!textToFlush) {
        return;
      }
      currentPartialText = "";

      console.log(`[AudioSocket] ${label} — flushing: "${textToFlush}"`);

      const ENABLE_SERVER_COMMANDS = process.env.ENABLE_SERVER_BIBLE_COMMANDS === "true";
      if (ENABLE_SERVER_COMMANDS) {
        if (!await executeTranscriptCommands(textToFlush, label, 1, true, turnSequence)) {
          const cmd = FastBibleParser.parse(textToFlush);
          if (cmd && cmd.name === "switch_bible_version") await enqueueCommand(cmd, label);
        }
      }

      resetPartialState();
    };

    transcriptionService.on("eager_eot",     () => handleEOT("EagerEndOfTurn"));
    transcriptionService.on("eot",           () => handleEOT("EndOfTurn"));
    transcriptionService.on("utterance_end", () => handleEOT("UtteranceEnd"));

    // ── Tier 3: Final transcript ───────────────────────────────────────────
    transcriptionService.on("final", async (
      displayText: string,
      confidence: number,
      recognitionText?: string,
    ) => {
      const textToParse = recognitionText || displayText;
      const turnSequence = utteranceSequence;
      // Capture and close synchronously so rapid consecutive commands never
      // share an occurrence namespace while this async handler is awaiting.
      utteranceOpen = false;
      console.log(`[AudioSocket][${T()}] FINAL [conf:${confidence?.toFixed(2)}]: "${textToParse.slice(0,80)}"`);
      currentPartialText = "";
      resetPartialState();

      ws.send(JSON.stringify({ type: "transcript_final", text: displayText }));

      // QUOTE MODE (trial): run once more on the final wording, then bank it.
      runQuoteMatch(textToParse, true);
      commitQuoteWords(textToParse);

      const ENABLE_SERVER_COMMANDS = process.env.ENABLE_SERVER_BIBLE_COMMANDS === "true";
      if (ENABLE_SERVER_COMMANDS) {
        const deterministicCommand = FastBibleParser.parse(textToParse);

        if (confidence != null && confidence < 0.5) {
          if (!isDeterministicNavigation(deterministicCommand) || confidence < 0.35) {
            console.log(`[AudioSocket] Final below threshold (${confidence?.toFixed(2)}) — skipping`);
            return;
          }
        }

        if (!await executeTranscriptCommands(textToParse, "Final", confidence ?? 1, true, turnSequence)) {
          if (deterministicCommand?.name === "switch_bible_version") {
            await enqueueCommand(deterministicCommand, "Final");
          }
        }
      }
    });

    // ── Error handling ─────────────────────────────────────────────────────
    // It has given up, so the reason goes to the operator; see the service.
    transcriptionService.on("error", (err: Error) => {
      console.error("[Deepgram] Error:", err);
      ws.send(JSON.stringify({ type: "connection_status", status: "disconnected" }));
      ws.send(JSON.stringify({ type: "error", message: err.message }));
    });

    // ── Incoming messages from the client ─────────────────────────────────
    let firstAudioAt = 0;
    let audioChunkCount = 0;
    let audioByteCount = 0;
    // Silence-gate state. lastVoiceAt starts at connection time so a socket that
    // never carries speech still suspends after IDLE_SUSPEND_MS.
    let lastVoiceAt = Date.now();
    let upstreamSuspended = false;
    const preroll: Buffer[] = [];
    ws.on("message", async (data: Buffer, isBinary: boolean) => {
      if (!isBinary) {
        try {
          const msg = JSON.parse(data.toString());

          if (msg.type === "set_strict_mode") {
            strictMode = !!msg.strictMode;
            transcriptionService.setStrictMode(strictMode);
            console.log(`[AudioSocket] Strict mode: ${msg.strictMode}`);
          }

          if (msg.type === "set_bible_version") {
            const requestedVersion = String(msg.version || "").toLowerCase();
            if (isBibleVersionCode(requestedVersion)) {
              activeVersion = requestedVersion;
              console.log(`[AudioSocket] Active Bible version: ${activeVersion.toUpperCase()}`);
            }
          }

          // QUOTE MODE (trial) and CONTEXTUAL MODE
          if (msg.type === "set_hfb_sub_mode") {
            const wantsQuote = msg.mode === "quote";
            // Switching context on or off must not cost a quote in progress its
            // words, so they are dropped only when quote mode itself changes.
            if (wantsQuote !== quoteModeEnabled) quoteRecentWords = [];
            quoteModeEnabled = wantsQuote;
            // A child of quote mode: the two engines run side by side.
            const wantsContextual = wantsQuote && msg.context === true;
            console.log(`[AudioSocket] HFB sub-mode: ${wantsQuote ? "quote" : "reference"}${wantsContextual ? " + context" : ""}`);
            if (quoteModeEnabled) {
              kjvQuoteIndex.ensureBuilt().catch((err) =>
                console.error("[AudioSocket] Failed to build KJV quote index", err),
              );
            }
            if (wantsContextual && !contextualModeEnabled) {
              // A fresh engine per entry to the mode: the evidence it has
              // accumulated belongs to the stretch of speech the operator was
              // listening to, and re-entering is a new question.
              contextualEngine = new ThematicEngine({ judge: judgeWithAI });
              // Load the verses and the model now, while nobody is waiting, so
              // the first suggestion does not pay for it.
              void warmVerseSearch().catch((err) =>
                console.error("[Contextual] Warm-up failed; the first search will retry", err),
              );
              contextualLastSent = "";
              contextualLastProgress = "";
              contextualModeEnabled = true;
            } else if (!wantsContextual && contextualModeEnabled) {
              contextualModeEnabled = false;
              contextualEngine = null;
              contextualLastSent = "";
              contextualLastProgress = "";
              // Tell the panel to clear, so leaving the mode does not leave a
              // suggestion sitting there until its own fade.
              contextualSequence += 1;
              ws.send(JSON.stringify({
                type: "thematic_suggestions",
                seq: contextualSequence,
                matchedVersion: "kjv",
                suggestions: [],
                serverDetectedAt: Date.now(),
              }));
            }
          }

          if (msg.type === "set_bible_context") {
            const book = String(msg.book || "").trim();
            const chapter = Number(msg.chapter);
            const verseStart = Number(msg.verse);
            if (book && chapter > 0 && verseStart > 0) {
              currentContext = { book, chapter, verseStart };
              transcriptionService.setContext(currentContext);
              console.log(
                `[AudioSocket] Active Bible context: ${book} ${chapter}:${verseStart}`,
              );
            }
          }

          if (msg.type === "hfb_trace_start") {
            traceId = String(msg.traceId || "");
            clientClickAt = Number(msg.clientClickAt) || null;
            firstAudioAt = 0;
            audioChunkCount = 0;
            audioByteCount = 0;
            currentPartialText = "";
            resetUtteranceTracking();
            transcriptionService.resetTranscriptContext();
            // The operator pressed Start. This socket outlives a failure, so
            // without this a service that had given up would stay that way.
            transcriptionService.connect();
            console.log("[HFB Trace] Session started", {
              traceId,
              clientToServerControlMs: clientClickAt
                ? Date.now() - clientClickAt
                : undefined,
            });
          }

        } catch (_) {}
        return;
      }
      if (!firstAudioAt) {
        firstAudioAt = Date.now();
        console.log(`[AudioSocket][${T()}] FIRST AUDIO CHUNK received`, {
          traceId,
          clickToServerAudioMs: clientClickAt
            ? firstAudioAt - clientClickAt
            : undefined,
        });
        ws.send(JSON.stringify({ type: "audio_status", status: "receiving" }));
      }
      audioChunkCount += 1;
      audioByteCount += data.length;

      // ── Silence gate ────────────────────────────────────────────────────
      // Deepgram bills the audio it receives, so forwarding an empty room is
      // paying for nothing. After IDLE_SUSPEND_MS of continuous sub-threshold
      // audio the upstream connection is dropped and frames stop being
      // forwarded; the first frame above the threshold resumes it, preceded by
      // a short pre-roll so the opening word is not clipped.
      const rms = frameRms(data);
      const isSpeech = rms >= SPEECH_RMS_THRESHOLD;
      const now = Date.now();

      if (isSpeech) {
        lastVoiceAt = now;
        if (upstreamSuspended) {
          upstreamSuspended = false;
          console.log(`[AudioSocket] Voice detected (rms ${Math.round(rms)}) — resuming Deepgram`);
          ws.send(JSON.stringify({ type: "audio_status", status: "receiving" }));
          for (const held of preroll) {
            transcriptionService.sendAudio(held);
            meterForwarded(held.length);
            // These frames were counted as withheld when they were held back.
            // Replaying them makes them billable, so take them off that total
            // or the two figures add up to more audio than the client sent.
            meterSuspended(-(held.length / BYTES_PER_SECOND) * 1000);
          }
        }
        preroll.length = 0;
      } else {
        if (upstreamSuspended) {
          // Hold recent silence so the resume carries the word's leading edge.
          preroll.push(data);
          if (preroll.length > PREROLL_CHUNKS) preroll.shift();
          meterSuspended((data.length / BYTES_PER_SECOND) * 1000);
          return;
        }
        if (now - lastVoiceAt >= IDLE_SUSPEND_MS) {
          upstreamSuspended = true;
          preroll.length = 0;
          console.log(
            `[AudioSocket] ${Math.round((now - lastVoiceAt) / 1000)}s of silence — suspending Deepgram to stop billing`
          );
          transcriptionService.stop();
          ws.send(JSON.stringify({ type: "audio_status", status: "idle" }));
          return;
        }
      }

      if (audioChunkCount === 1 || audioChunkCount % 25 === 0) {
        let peak = 0;
        for (let offset = 0; offset + 1 < data.length; offset += 2) {
          peak = Math.max(peak, Math.abs(data.readInt16LE(offset)));
        }
        console.log("[AudioSocket] PCM diagnostics", {
          chunk: audioChunkCount,
          chunkBytes: data.length,
          totalBytes: audioByteCount,
          rms: Math.round(rms),
          peak,
          suspended: upstreamSuspended,
        });
      }
      transcriptionService.sendAudio(data);
      meterForwarded(data.length);
    });

    ws.on("close", () => {
      console.log("[AudioSocket] Client disconnected");
      clearTimeout(sessionCeiling);
      transcriptionService.stop();
      void sermonRecorder?.end();
      void usageRecorder?.end(ceilingReached ? "max_duration" : "client_closed");
    });

    ws.on("error", (error) => {
      console.error("[AudioSocket] WebSocket error:", error);
      clearTimeout(sessionCeiling);
      transcriptionService.stop();
      void sermonRecorder?.end();
      void usageRecorder?.end("error");
    });
  });

  return wss;
}
