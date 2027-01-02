import { EventEmitter } from "events";
import {
  reportVendorFailure,
  billingReasonForStatus,
  type VendorFailureReason,
} from "../notifications/vendor-alert.service.js";
import WebSocket from "ws";
import { FastBibleParser } from "./fast-bible-parser.js";

/**
 * DeepgramTranscriptionService — QC56 Stage 3
 *
 * LATENCY FIXES APPLIED:
 * ─────────────────────────────────────────────────────────────────────────────
 * Fix 1 — speech_final wiring (CRITICAL, saves ~300–500ms):
 *   Previously `speech_final` was read into `isUtteranceEnd` but NEVER USED.
 *   The code only checked `is_final` (the slow endpointing signal, ~300–500ms
 *   after silence). Now `speech_final` (Deepgram's fast VAD signal, ~150ms
 *   after silence) is used as the primary trigger. `is_final` is kept as a
 *   fallback for edge cases where `speech_final` doesn't fire.
 * Fix 2 — Low-latency Deepgram parameters (QC56 Stage 4):
 *   - model=nova-2          → Nova-2 emits more frequent partials than Nova-3 (~300ms faster)
 *   - endpointing=100       → was 300 — 100ms silence triggers speech_final (saves ~200ms)
 *   - smart_format REMOVED  → smart_format adds post-processing delay on partials (~100ms)
 *   - vad_events=true       → enable SpeechStarted events
 *   NOTE: no_delay is NOT a valid parameter — removed (caused HTTP 400)
 *   NOTE: utterance_end_ms is NOT accepted on this account tier — removed (caused HTTP 400)
 * Fix 4 — KeepAlive to prevent 10-second Deepgram timeout during silence:
 *   Send a KeepAlive JSON message every 8 seconds while connected.
 *   Without this, Deepgram closes the connection with code 1011 after 10s
 *   of silence (e.g. during a long prayer or reading).
 */

// KeepAlive interval — must be less than Deepgram's 10-second timeout
const KEEPALIVE_INTERVAL_MS = 8000;
// Reconnect backoff. A fixed 500ms retry with no ceiling turns a persistent
// rejection (the HTTP 400s noted above, a revoked key, an outage) into a tight
// loop against the Deepgram API, so each attempt waits twice as long as the
// last up to RECONNECT_MAX_MS, and the run gives up after RECONNECT_MAX_ATTEMPTS.
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30000;
const RECONNECT_MAX_ATTEMPTS = 8;
/** How long a connection may take to open before it is dropped and tried again. */
const HANDSHAKE_TIMEOUT_MS = 10000;
const UNREACHABLE_MESSAGE = "Could not reach the speech service. Check the internet connection, then start again.";

/** For tests: a local server, short waits, and nobody emailed. */
export interface DeepgramServiceOptions {
  url?: string;
  handshakeTimeoutMs?: number;
  reconnectBaseMs?: number;
  reportFailure?: typeof reportVendorFailure;
}
const RECOGNITION_WINDOW_WORDS = 24;
/** More than an unfinished line can normally hold, so its opening stays readable. */
const TRANSCRIPT_WINDOW_WORDS = 60;
/**
 * Settled words after which a line ends without a pause.
 *
 * Deepgram's pause signal never comes for a preacher who does not pause, or
 * over music, and the live line then ran on for ever while its opening words
 * scrolled away unrecorded.
 */
const LINE_WORDS = 30;
/** The same, while a reference or command is half spoken: the two halves must share a line. */
const LINE_WORDS_MID_COMMAND = 45;

const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Could the next words complete something the last few began? "John chapter 3", "next". */
function endsMidCommand(text: string): boolean {
  const tail = takeLastWords(text, 6);
  return (
    /\b(?:chapters?|verses?)\b/i.test(tail) ||
    /\b(?:next|previous|last|first|second|third|to|from|\d+)[.,]?$/i.test(tail) ||
    FastBibleParser.parseStage(tail) !== null
  );
}

function takeLastWords(text: string, limit: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length > limit ? words.slice(-limit).join(" ") : words.join(" ");
}

/**
 * One transcription stream, reconnecting by itself.
 *
 * "error" MEANS IT HAS GIVEN UP, and its message is shown to the operator: the
 * client answers it by stopping the microphone. A fault that is being retried
 * says "disconnected" and "connecting" instead, and the microphone stays on.
 */
export class DeepgramTranscriptionService extends EventEmitter {
  private socket: WebSocket | null = null;
  private apiKey: string;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private pendingAudio: Buffer[] = [];
  private shouldReconnect = true;
  /**
   * Set when the handshake was refused for a reason retrying cannot fix.
   *
   * 402 and 401 are not network blips: the account needs paying or the key is
   * wrong, and the next eight attempts will be refused identically. Before
   * this, a 402 cost ninety seconds of backoff and told the operator only
   * "disconnected".
   */
  private fatalRefusal: { status: number; reason: VendorFailureReason } | null = null;
  /** Retrying has ended, so audio must not start it again. connect() and stop() clear it. */
  private gaveUp = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Settled segments of the line being spoken; endLine() empties it. */
  private finalizedTranscriptParts: string[] = [];
  private lineConfidence = 0;
  private utteranceParts: string[] = [];
  private sentAudioChunks = 0;
  private sentAudioBytes = 0;
  private deepgramMessageCount = 0;
  private reconnectAttempts = 0;

  constructor(private readonly options: DeepgramServiceOptions = {}) {
    super();
    this.apiKey = process.env.DEEPGRAM_API_KEY || "";
    if (!this.apiKey) {
      console.error("[Deepgram] DEEPGRAM_API_KEY is not configured");
    }
  }

  /** Start, or start again after giving up. Does nothing while a connection is open or opening. */
  connect(): void {
    if (this.socket) {
      console.log("[Deepgram] Already connected or connecting");
      return;
    }
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.open();
  }

  private open(): void {
    this.shouldReconnect = true;
    this.gaveUp = false;
    this.fatalRefusal = null;
    this.emit("connecting");
    if (!this.apiKey) {
      this.giveUp("Transcription is unavailable: the speech service is not set up.");
      return;
    }
    console.log(`[Deepgram] Connecting with Nova-3 (QC61 upgrade, Stage 4 low-latency params)...`);

    // Build the Deepgram WebSocket URL with all low-latency parameters
    const deepgramUrl = new URL(this.options.url ?? "wss://api.deepgram.com/v1/listen");
    // QC61: Upgraded to nova-3 — improved accuracy for Bible names, proper nouns, and
    // conversational speech. Nova-3 WER: 6.84% vs nova-2 WER: 9.09% (25% improvement).
    // Latency difference is negligible (~10ms p50) given the 3-tier predictive pipeline.
    deepgramUrl.searchParams.append("model", "nova-3");
    deepgramUrl.searchParams.append("language", "en-US");
    // smart_format REMOVED — adds ~100ms post-processing delay on every partial
    deepgramUrl.searchParams.append("interim_results", "true");
    // Interim parsing handles complete references before finalization. A short
    // endpoint keeps final transcript/navigation fallback below one second.
    deepgramUrl.searchParams.append("endpointing", "100");
    deepgramUrl.searchParams.append("numerals", "true");
    deepgramUrl.searchParams.append("encoding", "linear16");
    deepgramUrl.searchParams.append("sample_rate", "16000");
    deepgramUrl.searchParams.append("channels", "1");
    // vad_events=true — enable SpeechStarted events for early detection
    // NOTE: no_delay is NOT a valid parameter — removed (caused HTTP 400)
    // NOTE: utterance_end_ms is NOT accepted on this account tier — removed (caused HTTP 400)
    deepgramUrl.searchParams.append("vad_events", "true");

    // ── QC62: Keyterm Prompting — Tier 1 (Bible Books) + Tier 2 (Navigation) ──────────────
    //
    // Keyterms bias Deepgram's decoder probability toward domain-specific vocabulary.
    // This is NOT forced recognition — it increases confidence for rare/unusual words.
    // Zero latency impact: keyterms are sent once at connection time, not per-chunk.
    //
    // Tier 1: All 66 canonical Bible book names + spoken variants + common mispronunciations
    // Tier 2: Navigation and command phrases used in Qworship HFB
    //
    // Benefits every client of this endpoint. Today that is the web app alone,
    // Live Console included — it is a panel in the web client, not a separate
    // desktop app. No Electron or Tauri build of Qworship exists yet.
    const BIBLE_KEYTERMS: string[] = [
      // ── Old Testament ──────────────────────────────────────────────────────
      // Torah / Pentateuch
      "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy",
      // Historical Books
      "Joshua", "Judges", "Ruth",
      "First Samuel", "1 Samuel", "Second Samuel", "2 Samuel",
      "First Kings", "1 Kings", "Second Kings", "2 Kings",
      "First Chronicles", "1 Chronicles", "Second Chronicles", "2 Chronicles",
      "Ezra", "Nehemiah", "Esther",
      // Wisdom / Poetry
      "Job", "Psalms", "Psalm", "Proverbs", "Ecclesiastes", "Ecclesiasticus",
      "Song of Solomon", "Song of Songs", "Song of Song",
      // Major Prophets
      "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel",
      // Minor Prophets
      "Hosea", "Joel", "Amos", "Obadiah", "Obadia",
      "Jonah", "Micah", "Nahum", "Habakkuk", "Habakuk", "Habacuc",
      "Zephaniah", "Zephania", "Haggai", "Haggay",
      "Zechariah", "Zachariah", "Malachi", "Malacy",
      // ── New Testament ──────────────────────────────────────────────────────
      // Gospels
      "Matthew", "Mark", "Luke", "John",
      // Acts
      "Acts", "Acts of the Apostles",
      // Pauline Epistles
      "Romans",
      "First Corinthians", "1 Corinthians", "Second Corinthians", "2 Corinthians",
      "Galatians", "Galations",
      "Ephesians", "Philippians", "Philipians", "Colossians",
      "First Thessalonians", "1 Thessalonians", "Second Thessalonians", "2 Thessalonians",
      "First Timothy", "1 Timothy", "Second Timothy", "2 Timothy",
      "Titus", "Philemon",
      // General Epistles
      "Hebrews", "James",
      "First Peter", "1 Peter", "Second Peter", "2 Peter",
      "First John", "1 John", "Second John", "2 John", "Third John", "3 John",
      "Jude", "Revelation", "Revelations",
      // ── Tier 2: Navigation and HFB command phrases ─────────────────────────
      "show me", "show verse", "project", "display",
      "next verse", "previous verse", "next chapter", "previous chapter",
      "chapter", "verse", "chapter and verse",
      "King James", "New King James", "New International", "English Standard",
      "Amplified", "The Message",
      "KJV", "NKJV", "NIV", "ESV", "AMP", "MSG",
      "switch to", "change to", "read from", "open to",
      "let me see", "let us read", "turn to", "go to",
    ];

    const CANONICAL_BIBLE_BOOKS = [
      "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua",
      "Judges", "Ruth", "1 Samuel", "2 Samuel", "1 Kings", "2 Kings",
      "1 Chronicles", "2 Chronicles", "Ezra", "Nehemiah", "Esther", "Job",
      "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon", "Isaiah",
      "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel",
      "Amos", "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah",
      "Haggai", "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John",
      "Acts", "Romans", "1 Corinthians", "2 Corinthians", "Galatians",
      "Ephesians", "Philippians", "Colossians", "1 Thessalonians",
      "2 Thessalonians", "1 Timothy", "2 Timothy", "Titus", "Philemon",
      "Hebrews", "James", "1 Peter", "2 Peter", "1 John", "2 John", "3 John",
      "Jude", "Revelation",
    ];
    const SPOKEN_NUMBERED_BOOKS = [
      "First Samuel", "Second Samuel", "First Kings", "Second Kings",
      "First Chronicles", "Second Chronicles", "First Corinthians",
      "Second Corinthians", "First Thessalonians", "Second Thessalonians",
      "First Timothy", "Second Timothy", "First Peter", "Second Peter",
      "First John", "Second John", "Third John",
    ];
    const TRANSLATION_TERMS = [
      "King James", "New King James", "New International",
      "English Standard", "Amplified", "The Message",
      "Good News Translation", "New Living Translation",
      "New Revised Standard Version", "American Standard Version",
      "Young's Literal Translation", "World English Bible", "Webster Bible",
      "KJV", "NKJV", "NIV", "ESV", "AMP", "MSG", "GN", "NLT",
      "NRSV", "ASV", "YLT", "WEB", "WEBSTER",
    ];
    const ESSENTIAL_COMMANDS = [
      "chapter", "verse", "next verse", "previous verse", "switch to", "go to",
    ];
    const prioritizedKeyterms = [
      ...CANONICAL_BIBLE_BOOKS,
      ...TRANSLATION_TERMS,
      ...ESSENTIAL_COMMANDS,
      ...SPOKEN_NUMBERED_BOOKS,
    ].slice(0, 100);
    for (const term of prioritizedKeyterms) {
      deepgramUrl.searchParams.append("keyterm", term);
    }
    console.log(`[Deepgram] QC62: ${prioritizedKeyterms.length} keyterms loaded (Bible books + navigation)`);

    try {
      // Handlers use this constant, never `this.socket`: by the time one runs,
      // that may be a newer connection, and a late "open" sending through a
      // socket still connecting took the whole server down.
      const socket = new WebSocket(deepgramUrl.toString(), {
        // On timeout ws closes the attempt itself, then reports "close".
        handshakeTimeout: this.options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS,
        headers: {
          Authorization: `Token ${this.apiKey}`,
        },
      });
      this.socket = socket;

      // ws reports the HTTP status of a refused handshake here and nowhere
      // else; the "error" event that follows carries only a message string.
      // This is the only place the difference between "the network wobbled"
      // and "the account is unpaid" is actually available.
      socket.on("unexpected-response", (_req, res) => {
        const status = res.statusCode ?? 0;
        const reason = billingReasonForStatus(status);
        console.error(`[Deepgram] Handshake refused with HTTP ${status}`);
        if (reason) {
          this.fatalRefusal = { status, reason };
          // Not awaited: a live socket is mid-failure and must not wait on a
          // mailer. Claimed once per window, so the retries and every other
          // church hitting the same wall do not each send one.
          void (this.options.reportFailure ?? reportVendorFailure)({
            vendor: "deepgram",
            reason,
            detail: `HTTP ${status} on the transcription socket`,
          });
        }
        // Listening for this event makes closing the attempt our job. Left
        // open, it never reported "close", and the refusal was never read.
        socket.terminate();
      });

      socket.on("open", () => {
        this.emit("connected");
        console.log("[Deepgram] Connection established (Nova-3, QC61, Stage 4 low-latency mode)");
        // Fix 4: Start KeepAlive pings to prevent 10-second timeout during silence
        this._startKeepAlive();
        for (const chunk of this.pendingAudio) socket.send(chunk);
        this.pendingAudio = [];
      });

      socket.on("message", (data: WebSocket.Data) => {
        try {
          const response = JSON.parse(data.toString());
          this.deepgramMessageCount += 1;
          if (
            this.deepgramMessageCount === 1 ||
            response.type !== "Results" ||
            response.channel?.alternatives?.[0]?.transcript
          ) {
            console.log("[Deepgram] Incoming event", {
              count: this.deepgramMessageCount,
              type: response.type,
              isFinal: response.is_final,
              speechFinal: response.speech_final,
              transcript: response.channel?.alternatives?.[0]?.transcript || "",
              confidence: response.channel?.alternatives?.[0]?.confidence,
            });
          }

          if (response.type === "Results") {
            // Only now is it known to work: a service that accepts connections
            // and drops them must still run out of attempts.
            this.reconnectAttempts = 0;
            const transcript = response.channel?.alternatives?.[0]?.transcript;
            const confidence = response.channel?.alternatives?.[0]?.confidence;
            // Fix 1: Read speech_final — Deepgram's fast VAD signal (~150ms after silence)
            const speechFinal: boolean = response.speech_final === true;
            // The end of speech settles its words, whatever is_final says.
            const isFinal: boolean = response.is_final === true || speechFinal;

            if (transcript && transcript.trim()) {
              // is_final finalizes only the current audio segment; it does not
              // necessarily mean the speaker has finished. Accumulate finalized
              // segments and wait for speech_final before declaring the complete
              // utterance, otherwise references split across segments lose words.
              if (isFinal) {
                this.finalizedTranscriptParts.push(transcript.trim());
                this.lineConfidence = confidence;
                // Settled words, without waiting for the speaker to pause.
                this.emit("segment_final", transcript.trim());
                // Only track full utterances when sermon capture is listening.
                if (this.listenerCount("utterance_final") > 0) this.utteranceParts.push(transcript.trim());
              }
              const accumulated = [
                ...this.finalizedTranscriptParts,
                ...(isFinal ? [] : [transcript.trim()]),
              ].join(" ").trim();
              // Keep command recognition constant-time during uninterrupted
              // speech. The wider display window remains readable while the
              // parser receives only the words most likely to contain a newly
              // spoken Bible reference.
              const recognitionText = takeLastWords(
                accumulated || transcript,
                RECOGNITION_WINDOW_WORDS,
              );
              const displayText = takeLastWords(
                accumulated || transcript,
                TRANSCRIPT_WINDOW_WORDS,
              );

              if (speechFinal) {
                console.log(
                  `[Deepgram] Final (speech_final=${speechFinal}, is_final=${isFinal}): "${transcript.slice(0, 80)}"`
                );
                this.endLine();
              } else {
                this.emit(
                  "partial_raw",
                  recognitionText,
                  confidence,
                  displayText,
                );
                if (isFinal) {
                  const words = countWords(accumulated);
                  if (words >= (endsMidCommand(accumulated) ? LINE_WORDS_MID_COMMAND : LINE_WORDS)) {
                    this.endLine();
                  }
                }
              }
            }
          }

          // speech_final can arrive on an empty result after the words were
          // already finalized, so close the line and the utterance whatever
          // the transcript.
          if (response.type === "Results" && response.speech_final === true) {
            this.endLine();
            this.flushUtterance();
          }

          // UtteranceEnd — safety net: fires after utterance_end_ms of silence
          // if speech_final was missed (e.g. very short utterance, noisy audio)
          if (response.type === "UtteranceEnd") {
            console.log("[Deepgram] UtteranceEnd received (safety net)");
            this.flushUtterance();
            this.emit("utterance_end");
            this.finalizedTranscriptParts = [];
          }

          // SpeechStarted / SpeechFinished — informational VAD events
          if (response.type === "SpeechStarted") {
            console.log("[Deepgram] SpeechStarted");
            this.emit("speech_started");
          }
          if (response.type === "SpeechFinished") {
            console.log("[Deepgram] SpeechFinished");
          }

          // EagerEndOfTurn / EndOfTurn — Flux model end-of-turn events
          if (response.type === "EagerEndOfTurn") {
            this.emit("eager_eot");
          }
          if (response.type === "EndOfTurn") {
            this.emit("eot");
          }

          // KeepAlive acknowledgement — Deepgram echoes it back (informational)
          if (response.type === "KeepAlive") {
            // No-op: expected echo
          }

          // Errors from Deepgram
          if (response.type === "Error") {
            // Logged only: if it matters Deepgram closes, and that is handled.
            console.error("[Deepgram] API Error:", response);
          }
        } catch (err) {
          console.error("[Deepgram] Failed to parse message:", err);
        }
      });

      // Always followed by "close", which decides what happens next.
      socket.on("error", (err) => {
        console.error("[Deepgram] WebSocket error:", err.message);
      });

      socket.on("close", (code, reason) => {
        console.log(`[Deepgram] Connection closed: ${code} - ${reason}`);
        this.cleanup();
        this.emit("disconnected");
        this.retryOrGiveUp();
      });
    } catch (err) {
      console.error("[Deepgram] Could not start a connection:", err);
      this.cleanup();
      this.retryOrGiveUp();
    }
  }

  /** The only place a lost connection is retried, so the backoff cannot be bypassed. */
  private retryOrGiveUp() {
    if (!this.shouldReconnect) return;
    if (this.fatalRefusal) {
      // Retrying a 402 or a 401 is certain to fail. Stop, and say why in
      // terms the operator can act on -- "disconnected" taught them
      // nothing and sent them looking at their own wifi.
      console.error(
        `[Deepgram] Not reconnecting: HTTP ${this.fatalRefusal.status} is an account problem, not a network one.`,
      );
      this.giveUp(
        this.fatalRefusal.reason === "payment_required"
          ? "Transcription is unavailable: the speech service account needs payment. An administrator has been notified."
          : "Transcription is unavailable: the speech service rejected our credentials. An administrator has been notified.",
      );
      return;
    }
    if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) {
      console.error(`[Deepgram] Giving up after ${this.reconnectAttempts} reconnect attempts`);
      this.giveUp(UNREACHABLE_MESSAGE);
      return;
    }
    const delay = Math.min(
      (this.options.reconnectBaseMs ?? RECONNECT_BASE_MS) * 2 ** this.reconnectAttempts,
      RECONNECT_MAX_MS,
    );
    this.reconnectAttempts += 1;
    console.log(
      `[Deepgram] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${RECONNECT_MAX_ATTEMPTS})`,
    );
    this.emit("connecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private giveUp(message: string) {
    this.gaveUp = true;
    this.shouldReconnect = false;
    this.emit("error", new Error(message));
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // Fix 4: KeepAlive helpers — prevent Deepgram 1011 timeout during silence
  private _startKeepAlive() {
    this._stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        try {
          this.socket.send(JSON.stringify({ type: "KeepAlive" }));
        } catch (_) {
          // Non-fatal — connection may be closing
        }
      }
    }, KEEPALIVE_INTERVAL_MS);
  }

  private _stopKeepAlive() {
    if (this.keepAliveTimer !== null) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  sendAudio(buffer: Buffer) {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(buffer);
      this.sentAudioChunks += 1;
      this.sentAudioBytes += buffer.length;
      if (this.sentAudioChunks === 1 || this.sentAudioChunks % 25 === 0) {
        console.log("[Deepgram] PCM forwarded", {
          chunk: this.sentAudioChunks,
          chunkBytes: buffer.length,
          totalBytes: this.sentAudioBytes,
          socketBufferedBytes: this.socket.bufferedAmount,
        });
      }
    } else {
      this.pendingAudio.push(Buffer.from(buffer));
      if (this.pendingAudio.length > 25) this.pendingAudio.shift();
    }
    // Only after a deliberate stop(), when speech resumes. Audio arrives fifty
    // times a second, so a lost connection is left to its reconnect timer.
    if (!this.socket && !this.reconnectTimer && !this.gaveUp) {
      console.log("[Deepgram] Audio arrived while stopped, connecting...");
      this.connect();
    }
  }

  setStrictMode(strict: boolean) {
    console.log(`[Deepgram] Strict mode set to: ${strict}`);
  }

  setContext(context: any) {
    console.log("[Deepgram] Context updated:", context);
  }

  resetTranscriptContext() {
    this.flushUtterance();
    this.finalizedTranscriptParts = [];
  }

  /**
   * Ends the live line: everything settled since the last one, in full.
   *
   * Does nothing when nothing has settled, so a pause may be reported twice.
   * Sermon capture is separate and still waits for the real pause.
   */
  private endLine() {
    if (this.finalizedTranscriptParts.length === 0) return;
    const text = this.finalizedTranscriptParts.join(" ");
    this.finalizedTranscriptParts = [];
    this.emit("final", text, this.lineConfidence, takeLastWords(text, RECOGNITION_WINDOW_WORDS));
  }

  /**
   * Emits the complete utterance for sermon capture. It ends only at a real
   * pause, where a live line may end sooner, and is not lost when the stream
   * stops mid-utterance.
   */
  private flushUtterance() {
    if (this.utteranceParts.length === 0) return;
    const text = this.utteranceParts.join(" ");
    this.utteranceParts = [];
    this.emit("utterance_final", text);
  }

  stop() {
    this.shouldReconnect = false;
    // A deliberate stop ends this run, so a later resume (the socket's silence
    // gate reconnects through sendAudio) starts its backoff from scratch.
    this.reconnectAttempts = 0;
    this.gaveUp = false;
    this.clearReconnectTimer();
    this._stopKeepAlive();
    // cleanup() detaches and nulls this.socket, so hold our own reference.
    const socket = this.socket;
    this.cleanup();
    if (socket) {
      console.log("[Deepgram] Closing connection...");
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "CloseStream" }));
        setTimeout(() => socket.close(), 100);
      } else if (socket.readyState === WebSocket.CONNECTING) {
        // Aborting a handshake makes ws emit "error" asynchronously; cleanup()
        // left a no-op handler so that can't crash the process.
        socket.terminate();
      }
    }
  }

  private cleanup() {
    this.flushUtterance();
    this._stopKeepAlive();
    if (this.socket) {
      this.socket.removeAllListeners();
      // A detached socket can still emit "error" (e.g. an aborted handshake or
      // a late network failure). With no listener, EventEmitter throws and
      // takes down the whole server, including every other live console.
      this.socket.on("error", () => {});
      this.socket = null;
    }
    this.finalizedTranscriptParts = [];
  }
}
