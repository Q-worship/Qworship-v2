import { useEffect, useState } from "react";
import { deriveLtHealth, type LtHealth } from "@/lib/ltPush";

/** Only ever shown while the real address is still loading, or in local development. */
export const DEFAULT_LT_BASE_URL = "http://localhost:3400";

interface LtServiceState {
  baseUrl: string;
  configured: boolean | null;
  reachable: boolean | null;
}

async function getJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Where the OBS/NDI output pages live, and whether anything is answering there.
 *
 * Replaces five copies of `useState("http://localhost:3400")` + a fetch that
 * threw its failures away. The address arrives first (instant); the health
 * check follows (it waits for a probe), so the links appear straight away and
 * the warning only appears once we actually know.
 */
export function useLtService(): LtServiceState & { health: LtHealth } {
  const [state, setState] = useState<LtServiceState>({
    baseUrl: DEFAULT_LT_BASE_URL,
    configured: null,
    reachable: null,
  });

  useEffect(() => {
    let cancelled = false;

    getJson("/api/lower-third/config").then((data) => {
      if (cancelled || !data) return;
      setState((s) => ({
        ...s,
        baseUrl: typeof data.ltBaseUrl === "string" && data.ltBaseUrl ? data.ltBaseUrl : s.baseUrl,
        configured: typeof data.configured === "boolean" ? data.configured : s.configured,
      }));
    });

    getJson("/api/lower-third/status").then((data) => {
      if (cancelled || !data) return;
      setState((s) => ({
        baseUrl: typeof data.ltBaseUrl === "string" && data.ltBaseUrl ? data.ltBaseUrl : s.baseUrl,
        configured: typeof data.configured === "boolean" ? data.configured : s.configured,
        reachable: typeof data.reachable === "boolean" ? data.reachable : s.reachable,
      }));
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return { ...state, health: deriveLtHealth(state) };
}
