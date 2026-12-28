import { apiRequest, queryClient } from "@/lib/queryClient";
import { CAPABILITIES_KEY } from "@/lib/capabilityKey";

/**
 * The one place a server response becomes data or an Error.
 *
 * Every API module in lib/ goes through `request`, so no component ever holds
 * a Response, parses a body, or decides what "failed" means. That is the whole
 * point of the split: a screen asks for a thing and gets the thing.
 */

/**
 * Reads the server's message rather than inventing one, so a refusal explains
 * itself — a blocked downgrade says how many churches to release.
 *
 * apiRequest throws on a non-2xx before returning, and its message is the raw
 * body prefixed with the status ("409: {\"success\":false,...}"). Left alone
 * that JSON lands in a toast, so it is unpacked back into the sentence the
 * server actually wrote.
 */
export function readableError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const match = /^\d{3}:\s*(\{[\s\S]*\})$/.exec(raw.trim());
  if (match) {
    try {
      const body = JSON.parse(match[1]);
      noteStaleCapabilities(body);
      if (typeof body?.message === "string") return new Error(body.message);
    } catch {
      // Not JSON after all; fall through to the raw text.
    }
  }
  return new Error(raw);
}

/**
 * A plan refusal proves the cached capability answer is out of date.
 *
 * `useCapabilities` caches hard on purpose — a five minute `staleTime` and no
 * refetch on window focus, because a plan does not change while somebody is
 * running a service and refetching would put a request behind every alt-tab
 * on a Sunday morning. The cost is a window on the way DOWN: a church whose
 * subscription ends while the app sits open keeps its premium controls
 * looking unlocked until the cache turns over. The server refuses them
 * correctly throughout, so nothing is granted by the stale copy — but the
 * badges disagree with the entitlement, and a volunteer presses a control
 * that then fails.
 *
 * Rather than poll, this listens for the server saying no. `FEATURE_NOT_IN_PLAN`
 * is the server's confident verdict that the plan lacks something the client
 * believed it had, which can only happen when this cache is behind. One
 * invalidation then relocks every other control from the same stale answer,
 * so the first refusal is also the last.
 *
 * Deliberately only this errorType. A 402 for hours or storage
 * (`STORAGE_LIMIT_REACHED`, the socket's allowance close) says an allowance
 * is spent, NOT that the plan changed — refetching capabilities there would
 * be a request that cannot alter the answer.
 */
function noteStaleCapabilities(body: unknown): void {
  if ((body as { errorType?: string } | null)?.errorType !== "FEATURE_NOT_IN_PLAN") return;
  // Invalidate rather than write: the refusal carries the feature that failed,
  // not the whole capability set, and guessing the rest from one `false` is
  // how a client ends up locking something the account still holds.
  void queryClient.invalidateQueries({ queryKey: CAPABILITIES_KEY });
}

/** Runs a request, unwraps the body, and turns `success: false` into a throw. */
export async function request<T>(fn: () => Promise<Response>): Promise<T> {
  let res: Response;
  try {
    res = await fn();
  } catch (error) {
    throw readableError(error);
  }
  const body = await res.json().catch(() => null);
  if (body?.success === false) throw new Error(body.message || "Request failed");
  return body as T;
}

/** Shorthands, so modules below read as verbs rather than plumbing. */
export const get = <T>(path: string) => request<T>(() => apiRequest("GET", path));
export const put = <T>(path: string, body?: unknown) =>
  request<T>(() => apiRequest("PUT", path, body));
export const post = <T>(path: string, body?: unknown) =>
  request<T>(() => apiRequest("POST", path, body));
export const del = <T>(path: string) => request<T>(() => apiRequest("DELETE", path));
