/**
 * The lower-thirds / main-output service, as this server sees it.
 *
 * The pages OBS and NDI load (`/r/<id>` for the lower third, `/p/<id>` for the
 * main output) are NOT served by this app. They come from a separate service
 * whose address is the `LT_BASE_URL` setting. Everything in the product that
 * says "Preview", "Copy URL" or "Sent to stream" depends on that one address
 * being set to somewhere reachable, so this file is where the server finds out,
 * and says so, instead of every screen quietly pointing at `localhost`.
 */

/** Where the service listens on a developer's own machine. Not a production answer. */
export const DEFAULT_LT_BASE_URL = "http://localhost:3400";

type Env = Record<string, string | undefined>;

/** The address clients are told to use, without a trailing slash. */
export const ltBaseUrl = (env: Env = process.env): string => {
  const raw = (env.LT_BASE_URL ?? "").trim();
  return (raw || DEFAULT_LT_BASE_URL).replace(/\/+$/, "");
};

/**
 * Whether an address was actually configured.
 *
 * False means every URL we hand out is the localhost default. Inside a
 * container that is the container itself, and on a viewer's machine it is their
 * own computer: either way nothing is listening and the screens stay empty.
 */
export const isLtConfigured = (env: Env = process.env): boolean =>
  Boolean((env.LT_BASE_URL ?? "").trim());

export const LT_PROBE_TTL_MS = 30_000;
export const LT_PROBE_TIMEOUT_MS = 2_500;

interface ProbeOptions {
  ttlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Can this server reach the service at `base` right now?
 *
 * Any HTTP answer below 500 counts: a 404 on `/` still proves something is
 * listening, and we do not know (or need) the service's own health route. A 5xx
 * does not count, because that is what a proxy or Cloudflare answers when
 * nothing is behind it (522/523 included).
 *
 * The answer is cached briefly and concurrent callers share one request, so an
 * unauthenticated status endpoint cannot be used to make this server hammer
 * the service.
 */
export const createLtProbe = (options: ProbeOptions = {}) => {
  const ttlMs = options.ttlMs ?? LT_PROBE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? LT_PROBE_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;

  let cached: { base: string; at: number; reachable: boolean } | null = null;
  let inFlight: { base: string; promise: Promise<boolean> } | null = null;

  return (base: string): Promise<boolean> => {
    if (cached && cached.base === base && now() - cached.at < ttlMs) {
      return Promise.resolve(cached.reachable);
    }
    if (inFlight && inFlight.base === base) return inFlight.promise;

    const promise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let reachable = false;
      try {
        const res = await doFetch(`${base}/`, {
          method: "GET",
          signal: controller.signal,
          redirect: "manual",
        });
        reachable = res.status < 500;
        // We only wanted the status line. Let the socket go.
        try {
          await res.body?.cancel();
        } catch {
          /* nothing to release */
        }
      } catch {
        reachable = false;
      } finally {
        clearTimeout(timer);
      }
      cached = { base, at: now(), reachable };
      inFlight = null;
      return reachable;
    })();

    inFlight = { base, promise };
    return promise;
  };
};

export type LtErrorType =
  | "LT_UNREACHABLE"
  | "LT_AUTH_REJECTED"
  | "LT_BAD_RESPONSE";

export interface RelayedReply {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Turn the service's reply into what this server tells its own client.
 *
 * Three things the plain `res.status(x).json(await r.json())` it replaces got
 * wrong:
 *  - A successful reply with no JSON body (a 204, say) threw, and was reported
 *    as "service unavailable" even though the push had worked.
 *  - A 401/403 from the service means OUR key was refused, not that the
 *    person's session ended. Forwarded as-is, a client that treats 401 as
 *    "sign in again" would log somebody out over a server setting.
 *  - A failure with an unreadable body told the person nothing.
 */
export const relayUpstream = async (response: Response): Promise<RelayedReply> => {
  const text = await response.text().catch(() => "");
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }

  if (response.ok) return { status: response.status === 204 ? 200 : response.status, body: parsed ?? { ok: true } };

  if (response.status === 401 || response.status === 403) {
    return {
      status: 502,
      body: {
        error: "The lower-thirds service refused this server's key",
        errorType: "LT_AUTH_REJECTED" satisfies LtErrorType,
      },
    };
  }

  if (!parsed) {
    return {
      status: 502,
      body: {
        error: `The lower-thirds service answered ${response.status} with nothing we could read`,
        errorType: "LT_BAD_RESPONSE" satisfies LtErrorType,
      },
    };
  }

  return { status: response.status, body: parsed };
};

export const unreachableReply = (): RelayedReply => ({
  status: 502,
  body: {
    error: "Lower-thirds service unavailable",
    errorType: "LT_UNREACHABLE" satisfies LtErrorType,
  },
});
