/**
 * What happened when something was sent to the lower-third / Main (NDI) output,
 * in words a person standing in front of a congregation can act on.
 *
 * Both output stores used to fire the push and move on: the Main store threw
 * every failure away, the lower-third store only logged it to the console, and
 * both Preview buttons toasted "Sent to stream" regardless. A plan lock, a
 * service that is down and a missing user all looked identical to success, which
 * is how "Preview shows nothing" stayed a mystery. This file is the one place
 * that turns a response into a verdict.
 */

export type PushFailureReason =
  | "plan"
  | "session"
  | "unreachable"
  | "misconfigured"
  | "offline"
  | "no-user"
  | "error";

export type PushFailure = {
  ok: false;
  reason: PushFailureReason;
  /** Short toast title. */
  title: string;
  /** One sentence on what it means and what to do. */
  description: string;
};

export type PushResult = { ok: true } | PushFailure;

export const PUSH_OK: PushResult = { ok: true };

export const NO_USER_FAILURE: PushFailure = {
  ok: false,
  reason: "no-user",
  title: "Couldn't tell who you are",
  description: "Reload the page and try again. Nothing was sent to the stream.",
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

/**
 * Turn a failed response into a verdict.
 *
 * `status` is the HTTP status, or 0 when the request never got an answer at all
 * (offline, DNS, blocked). `body` is whatever JSON came back, or null.
 */
export function describePushFailure(status: number, body: unknown): PushFailure {
  const data = asRecord(body);
  const errorType = asString(data.errorType);

  if (status === 0) {
    return {
      ok: false,
      reason: "offline",
      title: "Can't reach Qworship",
      description: "Check your internet connection and try again. Nothing was sent to the stream.",
    };
  }

  if (status === 402) {
    const label = asString(data.featureLabel);
    return {
      ok: false,
      reason: "plan",
      title: label ? `${label} is on Standard` : "Included with Standard",
      description:
        asString(data.message) ?? "Upgrade to send this to your OBS/NDI source.",
    };
  }

  if (errorType === "LT_AUTH_REJECTED") {
    return {
      ok: false,
      reason: "misconfigured",
      title: "Streaming service setup problem",
      description:
        "The output service refused Qworship's connection, so nothing reached your OBS/NDI source. Please contact support.",
    };
  }

  if (errorType === "LT_UNREACHABLE" || errorType === "LT_BAD_RESPONSE" || status === 502 || status === 503 || status === 504) {
    return {
      ok: false,
      reason: "unreachable",
      title: "The streaming service isn't responding",
      description:
        "Nothing reached your OBS/NDI source. Try again in a moment, and contact support if it keeps happening.",
    };
  }

  if (status === 401) {
    return {
      ok: false,
      reason: "session",
      title: "Please sign in again",
      description: "Your session ended, so nothing was sent to the stream.",
    };
  }

  return {
    ok: false,
    reason: "error",
    title: "Couldn't send to the stream",
    description: asString(data.error) ?? asString(data.message) ?? `Something went wrong (${status}). Nothing was sent.`,
  };
}

// ─── Is the output service there at all? ──────────────────────────────────────

export type LtHealth = "checking" | "ok" | "not-configured" | "unreachable";

/**
 * Reduce what /config and /status report to one state for the screen.
 *
 * `configured` comes from /config (instant), `reachable` from /status (waits
 * for a probe), so for a moment only the first is known. Reachable wins: a
 * developer running the service on localhost has no LT_BASE_URL and a perfectly
 * working service.
 */
export function deriveLtHealth(state: {
  configured: boolean | null;
  reachable: boolean | null;
}): LtHealth {
  if (state.reachable === true) return "ok";
  if (state.reachable === false) return state.configured === false ? "not-configured" : "unreachable";
  return "checking";
}

export const LT_HEALTH_MESSAGE: Record<Exclude<LtHealth, "checking" | "ok">, { title: string; body: string }> = {
  "not-configured": {
    title: "Streaming output isn't connected yet",
    body: "The OBS/NDI links below point at an address that isn't running, so Preview and your browser source will stay empty. Please contact support to have the output service connected.",
  },
  unreachable: {
    title: "Streaming output isn't responding",
    body: "Qworship can't reach the output service right now, so Preview and your browser source may stay empty. Try again in a moment, and contact support if this continues.",
  },
};

/**
 * Send one state push to the output service (via our server) and say how it went.
 *
 * Never throws: a request that gets no answer comes back as a verdict, so a
 * caller that ignores the result (every live push does) cannot leak an
 * unhandled rejection, and a caller that reads it (Preview) can tell the person.
 */
export async function postLtPush(
  body: unknown,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<PushResult> {
  let res: Response;
  try {
    res = await fetchImpl("/api/lower-third/push", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    return describePushFailure(0, null);
  }
  if (res.ok) return PUSH_OK;

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return describePushFailure(res.status, data);
}
