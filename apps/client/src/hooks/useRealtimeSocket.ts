import { useState, useRef, useCallback, useEffect } from "react";
import { nextRetryDelay, retriesUsed } from "@/lib/voiceReconnect";

/** RMS of a 16-bit PCM frame below which audio counts as silence. Speech sits well above 1000. */
const SPEECH_RMS_THRESHOLD = 400;
/** Unbroken silence after which the browser stops uploading. Longer than the server's own grace. */
const CLIENT_SILENCE_MS = 30000;
/** Frames of silence held back so resuming carries the word's leading edge. */
const CLIENT_PREROLL_CHUNKS = 10;

interface RealtimeSocketProps {
  onSocketOpen?: () => void;
  onBibleMatch: (result: any) => void;
  onPartialTranscript?: (text: string, metadata?: {
    confidence?: number;
    serverReceivedAt?: number;
    clientReceivedAt: number;
    detectedReferences?: Array<{
      book: string;
      chapter: number;
      verse: number;
      formatted: string;
      start?: number;
      end?: number;
    }>;
  }) => void;
  onFinalTranscript?: (text: string) => void;
  onSleepCommand?: () => void;
  onWakeCommand?: () => void;
  onVersionChange?: (version: string) => void;
  onConnectionStatus?: (status: "idle" | "connecting" | "connected" | "disconnected") => void;
  onReferenceStage?: (data: {
    book: string;
    chapter: number;
    serverDetectedAt?: number;
  }) => void;
  onError?: (message: string) => void;
  onAudioStatus?: (status: "receiving" | "idle") => void;
  /**
   * The church is near, at, or past its monthly hours.
   *
   * "stopped" means the stream has already ended — the server closes the
   * socket after sending it, so this is a notification, not a chance to
   * intervene.
   */
  onAllowance?: (notice: {
    /**
     * `blocked` is a refusal to START — nobody is mid-sentence. `stopped` is
     * a stream already cut after its grace ran out, DURING a service. Both
     * open the same dialog now, but they are not the same sentence, and the
     * server has always sent them as two message types; they used to be
     * collapsed here, which left the client unable to tell a church turned
     * away at the door from one cut off mid-sermon.
     */
    level: "warning" | "grace" | "stopped" | "blocked";
    message: string;
    remainingHours?: number;
    graceMinutes?: number;
    allowanceHours?: number;
    usedHours?: number;
    /**
     * Whether the allowance is a trial's, which never refills with the month.
     * Absent from older servers, so a caller must treat undefined as "do not
     * claim either way" rather than as false.
     */
    trialRun?: boolean;
  }) => void;
  /** QUOTE MODE (trial) */
  onVerseSuggestion?: (data: {
    seq: number;
    matchedVersion: string;
    candidate: {
      book: string;
      chapter: number;
      verse: number;
      verseEnd?: number;
      consecutiveWords: number;
      score: number;
      startsAtVerseStart: boolean;
      text: string;
      matchedText: string;
    };
    serverDetectedAt?: number;
  }) => void;
  /**
   * CONTEXTUAL MODE: the thematic engine's ranked candidates, or an empty list
   * when it has nothing — which is the normal answer and means "clear the
   * panel", not "no message arrived". A separate callback from
   * `onVerseSuggestion` because the two say different things: that one says
   * the preacher is READING this verse, this one only says it is related.
   */
  onThematicSuggestions?: (data: {
    seq: number;
    matchedVersion: string;
    /** The AI's name for the subject, or "" when it did not answer. */
    theme?: string;
    suggestions: Array<{
      book: string;
      chapter: number;
      verse: number;
      text: string;
      /** Consecutive windows of speech this verse has held near the top. */
      windowsHeld: number;
      /** How long it has been held, for "held 40s". */
      heldMs: number;
      /** 0-100, how related the AI judged it to the theme; null when it did not answer. */
      confidence?: number | null;
    }>;
    serverDetectedAt?: number;
  }) => void;
  /**
   * CONTEXTUAL MODE: whether the engine is getting anywhere, with no claim
   * about WHAT. `forming` is evidence held by the most promising verse that has
   * not yet earned the screen, `needed` the gate it is counting towards, and
   * `reciting` whether the last window was skipped for being too close to the
   * speech. Separate from onThematicSuggestions on purpose: that drives the
   * panel's dwell, this only says whether anything is happening.
   */
  onThematicProgress?: (data: {
    forming: number;
    needed: number;
    reciting: boolean;
  }) => void;
  onNavigation?: (
    commandType: string,
    direction: "next" | "previous" | undefined,
    targetVerse?: number,
    offset?: number,
    targetChapter?: number,
    serverTimestamp?: number,
  ) => void;
}

export const useRealtimeSocket = ({
  onBibleMatch,
  onPartialTranscript,
  onFinalTranscript,
  onSleepCommand,
  onWakeCommand,
  onVersionChange,
  onConnectionStatus,
  onReferenceStage,
  onSocketOpen,
  onError,
  onAudioStatus,
  onAllowance,
  onNavigation,
  onVerseSuggestion,
  onThematicSuggestions,
  onThematicProgress,
}: RealtimeSocketProps) => {
  const socketRef = useRef<WebSocket | null>(null);
  const pendingAudioRef = useRef<Int16Array[]>([]);
  const pendingControlRef = useRef<string[]>([]);
  const sentAudioChunksRef = useRef(0);
  // Voice-gate state: when the last speech was heard, whether upload is paused,
  // and the frames held back so a resume does not clip the opening word.
  const lastVoiceAtRef = useRef(Date.now());
  const gatedRef = useRef(false);
  const prerollRef = useRef<Int16Array[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  // A dropped connection is retried a few times without troubling the operator;
  // see lib/voiceReconnect.ts.
  const retriesRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const gaveUpRef = useRef(false);
  /** The next "connecting" is our own retry, so the panel is not told. */
  const quietRef = useRef(false);

  const clearRetry = () => {
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  };

  // Store callbacks in refs to avoid causing re-renders/re-creation of connect()
  const callbacks = useRef<RealtimeSocketProps>({
    onSocketOpen,
    onBibleMatch,
    onPartialTranscript,
    onFinalTranscript,
    onSleepCommand,
    onWakeCommand,
    onVersionChange,
    onConnectionStatus,
    onReferenceStage,
    onError,
    onAudioStatus,
  onAllowance,
    onNavigation,
    onVerseSuggestion,
    onThematicSuggestions,
    onThematicProgress,
  });

  // Update refs on every render
  useEffect(() => {
    callbacks.current = {
      onSocketOpen,
      onBibleMatch,
      onPartialTranscript,
      onFinalTranscript,
      onSleepCommand,
      onWakeCommand,
      onVersionChange,
      onConnectionStatus,
      onReferenceStage,
      onError,
      onAudioStatus,
  onAllowance,
      onNavigation,
      onVerseSuggestion,
      onThematicSuggestions,
      onThematicProgress,
    };
  });

  const open = useCallback(() => {
    if (
      socketRef.current &&
      (socketRef.current.readyState === WebSocket.OPEN ||
        socketRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const baseUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:5000';
    const wsUrl = `${baseUrl}/api/bible/audio-stream`;
    // The server now requires this token: streaming costs money per second, so
    // an unauthenticated socket is refused with code 4401.
    const token = localStorage.getItem("token");
    if (!token) {
      console.error("[HFB Socket] No auth token — cannot open the voice service");
      callbacks.current.onError?.("Please sign in again to use hands-free Bible");
      return;
    }

    console.info("[HFB Socket] Connecting", { wsUrl });
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    // The server tells the client its hours are used up and then closes with 4402. The notice
    // and the close both reach the caller, but it must hear it once.
    let allowanceStopHeard = false;
    let openedAt = 0;

    ws.onopen = () => {
      if (socketRef.current !== ws) return; // released by disconnect() while connecting
      console.info("[HFB Socket][4/5] Browser WebSocket open", {
        wsUrl,
        queuedChunks: pendingAudioRef.current.length,
      });
      openedAt = Date.now();
      setIsConnected(true);
      callbacks.current.onSocketOpen?.();
      for (const message of pendingControlRef.current) ws.send(message);
      pendingControlRef.current = [];
      for (const chunk of pendingAudioRef.current) ws.send(chunk);
      pendingAudioRef.current = [];
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        const cb = callbacks.current;

        switch (data.type) {
          case "transcript_partial":
            console.info("[HFB Socket][5/5] Partial transcript received", {
              text: data.text,
              confidence: data.confidence,
              detectedReferences: data.detectedReferences,
            });
            cb.onPartialTranscript?.(data.text, {
              confidence: data.confidence,
              serverReceivedAt: data.serverReceivedAt,
              clientReceivedAt: Date.now(),
              detectedReferences: data.detectedReferences,
            });
            break;
          case "transcript_final":
            console.info("[HFB Socket][5/5] Final transcript received", {
              text: data.text,
            });
            cb.onFinalTranscript?.(data.text);
            break;
          case "bible_match":
            cb.onBibleMatch?.(data);
            break;
          case "sleep_command":
            cb.onSleepCommand?.();
            break;
          case "wake_command":
            cb.onWakeCommand?.();
            break;
          case "version_change":
            cb.onVersionChange?.(data.requestedVersion);
            break;
          case "connection_status":
            console.info("[HFB Socket] Deepgram status", data.status);
            if (quietRef.current) {
              quietRef.current = false;
              if (data.status === "connecting") break;
            }
            cb.onConnectionStatus?.(data.status);
            break;
          case "audio_status":
            console.info("[HFB Socket][4/5] Server confirmed PCM receipt", data);
            cb.onAudioStatus?.(data.status);
            break;
          case "navigation":
            cb.onNavigation?.(
              data.commandType,
              data.direction,
              data.targetVerse,
              data.offset,
              data.targetChapter,
              data.serverTimestamp || data.serverDetectedAt,
            );
            break;
          case "reference_stage":
            cb.onReferenceStage?.(data);
            break;
          case "verse_suggestion":
            cb.onVerseSuggestion?.(data);
            break;
          // CONTEXTUAL MODE. An empty `suggestions` is meaningful: the engine
          // has nothing, or the operator has left the mode, and the panel
          // should clear rather than hold a theme the preacher has moved on
          // from.
          case "thematic_suggestions":
            cb.onThematicSuggestions?.(data);
            break;
          case "thematic_progress":
            cb.onThematicProgress?.(data);
            break;
          // The three allowance notices, in the order a church meets them:
          // running low, out but still running on grace, and stopped. They are
          // surfaced through one callback with a severity so a caller can pick
          // its own treatment without learning three message names.
          case "allowance_warning":
            console.warn("[RealtimeSocket] Allowance low:", data.message);
            cb.onAllowance?.({ level: "warning", message: data.message, ...data });
            break;
          case "allowance_exhausted":
            console.warn("[RealtimeSocket] Allowance spent, grace running:", data.message);
            cb.onAllowance?.({ level: "grace", message: data.message, ...data });
            break;
          case "allowance_blocked":
          case "allowance_stopped":
            console.error("[RealtimeSocket] Allowance enforced:", data.message);
            allowanceStopHeard = true;
            cb.onAllowance?.({
              // Both end listening; only the first is a refusal to start.
              level: data.type === "allowance_blocked" ? "blocked" : "stopped",
              message: data.message,
              ...data,
            });
            break;
          case "error":
            console.error("[RealtimeSocket] Server error:", data.message);
            cb.onError?.(data.message || "Voice service error");
            break;
        }
      } catch (err) {
        console.error("[RealtimeSocket] Failed to parse message", err);
      }
    };

    ws.onclose = (event) => {
      console.log("[RealtimeSocket] Disconnected from server", { code: event.code });
      // A socket released by disconnect() closes up to 500ms later; by then a
      // newer socket may be current and must not be cleared.
      if (socketRef.current !== ws) return;
      socketRef.current = null;
      const used = retriesUsed(retriesRef.current, openedAt ? Date.now() - openedAt : 0);
      const delay = nextRetryDelay(event.code, used);
      if (delay !== null) {
        retriesRef.current = used + 1;
        quietRef.current = true;
        console.info(`[HFB Socket] Connection dropped — quiet retry ${used + 1} in ${delay}ms`);
        clearRetry();
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          open();
        }, delay);
        setIsConnected(false);
        return;
      }
      quietRef.current = false;
      gaveUpRef.current = true;
      // The server refuses a stream it cannot bill or cannot trust, and ends one
      // that has run past the session ceiling. Each needs its own message.
      if (event.code === 4401) {
        callbacks.current.onError?.("Your session expired. Please sign in again.");
      } else if (event.code === 4403) {
        callbacks.current.onError?.("This app is not allowed to use the voice service.");
      } else if (event.code === 4408) {
        callbacks.current.onError?.("Voice session ended after reaching its time limit. Start it again to continue.");
      } else if (event.code === 4402 && !allowanceStopHeard) {
        // Closed for hours with the notice not having arrived first: still end listening
        allowanceStopHeard = true;
        callbacks.current.onAllowance?.({
          level: "stopped",
          message: "This month's hands-free Bible hours are used up. Buy more hours to start again.",
        });
      } else if (event.code < 4000) {
        callbacks.current.onError?.("Lost the connection to the voice service. Press Start to try again.");
      }
      setIsConnected(false);
    };

    ws.onerror = (err) => {
      // Closing a released socket that was still connecting fires "error" in
      // the browser. That's expected teardown, not a failure to report.
      if (socketRef.current !== ws) return;
      // "close" always follows, and decides whether to retry or say so.
      console.error("[RealtimeSocket] WebSocket Error:", err);
    };

    socketRef.current = ws;
  }, []);

  /**
   * Connect, unless a quiet retry is already under way or the tries are spent.
   * `fresh` is the operator pressing Start, which always tries again.
   */
  const connect = useCallback(({ fresh = false } = {}) => {
    if (fresh) gaveUpRef.current = false;
    if (gaveUpRef.current || retryTimerRef.current !== null) return;
    if (!socketRef.current) {
      retriesRef.current = 0;
      quietRef.current = false;
    }
    open();
  }, [open]);

  const disconnect = useCallback(() => {
    clearRetry();
    retriesRef.current = 0;
    gaveUpRef.current = false;
    quietRef.current = false;
    const socketToClose = socketRef.current;
    // Release it now so an immediate connect() (remount, page change) opens a
    // fresh socket instead of seeing this one as open and doing nothing.
    socketRef.current = null;
    if (socketToClose) {
      // Small delay to let final bits transmit
      setTimeout(() => {
        if (socketToClose.readyState === WebSocket.OPEN || socketToClose.readyState === WebSocket.CONNECTING) {
          socketToClose.close();
        }
      }, 500);
    }
    pendingAudioRef.current = [];
    pendingControlRef.current = [];
    sentAudioChunksRef.current = 0;
    prerollRef.current = [];
    gatedRef.current = false;
    lastVoiceAtRef.current = Date.now();
    setIsConnected(false);
  }, []);

  const sendPCMData = useCallback((pcmBuffer: Int16Array) => {
    // ── Voice gate ────────────────────────────────────────────────────────
    // Every frame sent is a frame Deepgram bills, and an open microphone in a
    // quiet room produces them continuously. The server gates as well, so this
    // is deliberately conservative: it only stops after a long unbroken stretch
    // of quiet, and it holds a pre-roll so resuming never clips the first word.
    let sumSquares = 0;
    for (let i = 0; i < pcmBuffer.length; i += 1) {
      sumSquares += pcmBuffer[i] * pcmBuffer[i];
    }
    const rms = pcmBuffer.length ? Math.sqrt(sumSquares / pcmBuffer.length) : 0;
    const now = Date.now();

    if (rms >= SPEECH_RMS_THRESHOLD) {
      lastVoiceAtRef.current = now;
      if (gatedRef.current) {
        gatedRef.current = false;
        console.info("[HFB Socket] Voice resumed — streaming again");
        if (socketRef.current?.readyState === WebSocket.OPEN) {
          for (const held of prerollRef.current) socketRef.current.send(held);
        }
      }
      prerollRef.current = [];
    } else if (gatedRef.current) {
      prerollRef.current.push(pcmBuffer.slice());
      if (prerollRef.current.length > CLIENT_PREROLL_CHUNKS) prerollRef.current.shift();
      return;
    } else if (now - lastVoiceAtRef.current >= CLIENT_SILENCE_MS) {
      gatedRef.current = true;
      prerollRef.current = [];
      console.info(`[HFB Socket] ${Math.round((now - lastVoiceAtRef.current) / 1000)}s of silence — pausing upload`);
      return;
    }

    if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
      socketRef.current.send(pcmBuffer);
      sentAudioChunksRef.current += 1;
      if (sentAudioChunksRef.current === 1 || sentAudioChunksRef.current % 25 === 0) {
        console.info("[HFB Socket][4/5] PCM sent to server", {
          chunk: sentAudioChunksRef.current,
          samples: pcmBuffer.length,
          bytes: pcmBuffer.byteLength,
          bufferedAmount: socketRef.current.bufferedAmount,
        });
      }
    } else if (socketRef.current?.readyState === WebSocket.CONNECTING || retryTimerRef.current !== null) {
      // Preserve at most one second of 20ms chunks so the first spoken words
      // are not lost while the warm connection finishes opening.
      pendingAudioRef.current.push(pcmBuffer.slice());
      if (pendingAudioRef.current.length > 50) pendingAudioRef.current.shift();
    } else {
      console.warn("[HFB Socket] PCM dropped because socket is not open", {
        readyState: socketRef.current?.readyState ?? "no socket",
      });
    }
  }, []);

  const setStrictMode = useCallback((strict: boolean) => {
    if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: "set_strict_mode", strictMode: strict }));
    }
  }, []);

  const setBibleVersion = useCallback((version: string) => {
    const message = JSON.stringify({
      type: "set_bible_version",
      version: version.toLowerCase(),
    });
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(message);
    } else {
      pendingControlRef.current.push(message);
    }
  }, []);

  const setBibleContext = useCallback((context: {
    book: string;
    chapter: number;
    verse: number;
  }) => {
    const message = JSON.stringify({ type: "set_bible_context", ...context });
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(message);
    } else {
      pendingControlRef.current.push(message);
    }
  }, []);

  /**
   * Tell the server which hands-free sub-mode to run.
   *
   * "quote" runs the verbatim KJV matcher and "reference" does not. `context`
   * adds the thematic engine beside quote mode; without quote it does nothing.
   */
  const setHfbSubMode = useCallback((mode: "reference" | "quote", context: boolean) => {
    const message = JSON.stringify({ type: "set_hfb_sub_mode", mode, context });
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(message);
    } else {
      pendingControlRef.current.push(message);
    }
  }, []);

  const beginSessionTrace = useCallback((clientClickAt: number) => {
    const message = JSON.stringify({
      type: "hfb_trace_start",
      traceId: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
      clientClickAt,
    });
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(message);
    } else {
      pendingControlRef.current.push(message);
    }
  }, []);

  return {
    isConnected,
    connect,
    disconnect,
    sendPCMData,
    setStrictMode,
    setBibleVersion,
    setBibleContext,
    beginSessionTrace,
    setHfbSubMode,
  };
};
