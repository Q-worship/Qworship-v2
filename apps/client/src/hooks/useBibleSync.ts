import { useState, useCallback, useEffect } from "react";
import { bibleVersionNeedsPlan } from "@qworship/shared";
import { db } from "../lib/db";
import { apiClient } from "../lib/api";
import { useBibleRAMCache } from "../features/dashboard/hooks/useBibleRAMCache";
import { queryClient } from "../lib/queryClient";
import { fetchCapabilities, CAPABILITIES_KEY } from "../lib/billingApi";

const versionHydrations = new Map<string, Promise<void>>();
const REVISION_CHECK_INTERVAL_MS = 5 * 60 * 1000;
let revisionCheck: Promise<Record<string, number>> | null = null;
let revisionCheckedAt = 0;
let cachedRevisions: Record<string, number> = {};

export interface BibleSyncProgress {
  completed: number;
  total: number;
  version?: string;
  status: "checking" | "downloading" | "ready";
}

/**
 * The server refused this translation because the church's plan does not include it (402
 * Payment Required). Only ever true for a translation that needs a plan: a refusal of the free
 * one would be a real fault and is treated as one.
 */
/**
 * The versions this church may actually download.
 *
 * Asked BEFORE requesting anything, rather than discovered by being refused.
 * Every startup used to request all thirteen translations and collect twelve
 * 402s -- the refusals were handled, so nothing broke, but each one is a round
 * trip nobody could ever use, on the slowest path in the app.
 *
 * Read from the cache the rest of the app already fills; if it is not there
 * yet, fetched once. A failure to find out is treated as KJV-only, which is
 * the version every plan has: the wrong guess then costs a church a download
 * it could have had, and the next sync gets it. Guessing the other way would
 * put the twelve refusals back.
 */
const allowedVersions = async (versions: string[]): Promise<string[]> => {
  let allVersions = false;
  try {
    const cached = queryClient.getQueryData<{ capabilities?: { features?: Record<string, boolean> } }>(
      CAPABILITIES_KEY,
    );
    const capabilities = cached?.capabilities ?? (await fetchCapabilities()).capabilities;
    allVersions = capabilities?.features?.["bible.allVersions"] === true;
  } catch {
    allVersions = false;
  }
  if (allVersions) return versions;
  return versions.filter((version) => !bibleVersionNeedsPlan(version));
};

export const isPlanLockedError = (version: string, error: unknown): boolean =>
  bibleVersionNeedsPlan(version) &&
  (error as { response?: { status?: number } } | null)?.response?.status === 402;

export const checkBibleCacheRevisions = (
  force = false,
): Promise<Record<string, number>> => {
  // A forced refresh bypasses the five-minute cache, not an identical request
  // already in flight. Sharing the active check prevents double invalidation.
  if (revisionCheck) return revisionCheck;
  if (!force && revisionCheckedAt && Date.now() - revisionCheckedAt < REVISION_CHECK_INTERVAL_MS) {
    return Promise.resolve(cachedRevisions);
  }

  revisionCheck = (async () => {
    const response = await apiClient.get('/bible/revisions');
    const revisions: Record<string, number> = response.data?.revisions || {};
    const localStates = await db.syncState.toArray();
    const staleVersions = localStates
      .filter(state => state.status === 'synced' &&
        Number(state.revision || 1) !== Number(revisions[state.version] || 1))
      .map(state => state.version);

    if (staleVersions.length) {
      await db.transaction('rw', db.verses, db.syncState, async () => {
        for (const version of staleVersions) {
          await db.verses.where('version').equals(version).delete();
          await db.syncState.delete(version);
        }
      });
      staleVersions.forEach(version => useBibleRAMCache.getState().clearVersion(version));
      window.dispatchEvent(new CustomEvent('qworship:bible-cache-invalidated', {
        detail: { versions: staleVersions },
      }));
      console.info('[Offline Bible] Invalidated stale translations', staleVersions);
    }

    revisionCheckedAt = Date.now();
    cachedRevisions = revisions;
    return revisions;
  })().finally(() => {
    revisionCheck = null;
  });
  return revisionCheck;
};

export const ensureBibleVersionCached = (rawVersion: string): Promise<void> => {
  const version = rawVersion.toLowerCase();
  const existing = versionHydrations.get(version);
  if (existing) return existing;

  const hydration = (async () => {
    const revisions = await checkBibleCacheRevisions();
    const state = await db.syncState.get(version);
    const remoteRevision = Number(revisions[version] || 1);
    const localCount = await db.verses.where("version").equals(version).count();

    if (
      state?.status === "synced" &&
      state.revision === remoteRevision &&
      localCount > 0 &&
      (!state.totalVerses || state.totalVerses === localCount)
    ) {
      if (!useBibleRAMCache.getState().dictionary[version]) {
        const localVerses = await db.verses.where("version").equals(version).toArray();
        useBibleRAMCache.getState().setVersionInRam(version, localVerses);
      }
      return;
    }

    await db.syncState.put({
      version,
      status: "downloading",
      syncedAt: Date.now(),
      revision: state?.revision,
    });
    const response = await apiClient.get(`/bible/export/${version}`);
    if (!response.data?.success || !Array.isArray(response.data?.verses)) {
      throw new Error("Invalid Bible export payload");
    }
    const verses = response.data.verses;
    const exportedTotal = Number(response.data.total);
    if (Number.isFinite(exportedTotal) && verses.length !== exportedTotal) {
      throw new Error(`${version.toUpperCase()} export was truncated during download`);
    }
    await db.transaction('rw', db.verses, db.syncState, async () => {
      await db.verses.where('version').equals(version).delete();
      await db.verses.bulkAdd(verses);
      await db.syncState.put({
        version,
        status: "synced",
        syncedAt: Date.now(),
        totalVerses: verses.length,
        revision: Number(response.data.revision || remoteRevision),
      });
    });
    useBibleRAMCache.getState().setVersionInRam(version, verses);
    console.info(`[Offline Bible] ${version.toUpperCase()} is ready in IndexedDB and RAM`);
  })()
    .catch(async (error) => {
      if (isPlanLockedError(version, error)) {
        // Not a failure of this device: leave no "downloading" or "error" mark behind, so it
        // is simply fetched once the church has a plan that includes it
        await db.syncState.delete(version);
        console.info(`[Offline Bible] ${version.toUpperCase()} is not included in this plan`);
        throw error;
      }
      console.error(`[Offline Bible] Failed to hydrate ${version}:`, error);
      await db.syncState.put({
        version,
        status: "error",
        syncedAt: Date.now(),
      });
      throw error;
    })
    .finally(() => {
      versionHydrations.delete(version);
    });

  versionHydrations.set(version, hydration);
  return hydration;
};

export const syncAllBibleVersions = async (
  onProgress?: (progress: BibleSyncProgress) => void,
): Promise<string[]> => {
  onProgress?.({ completed: 0, total: 1, status: "checking" });
  const [catalogResponse] = await Promise.all([
    apiClient.get('/bible/translations'),
    checkBibleCacheRevisions(true),
  ]);
  const translations = Array.isArray(catalogResponse.data?.translations)
    ? catalogResponse.data.translations
    : [];
  const versions = translations
    .filter((translation: any) => translation?.imported)
    .map((translation: any) => String(translation.code || '').toLowerCase())
    .filter(Boolean);
  if (!versions.length) throw new Error("No imported Bible translations are available to synchronize");

  const permitted = await allowedVersions(versions);
  if (!permitted.length) throw new Error("No imported Bible translations are available to synchronize");

  // The translations this device now holds for this church
  const available: string[] = [];
  for (let index = 0; index < permitted.length; index += 1) {
    const version = permitted[index];
    onProgress?.({ completed: index, total: permitted.length, version, status: "downloading" });
    try {
      await ensureBibleVersionCached(version);
      available.push(version);
    } catch (error) {
      // Still tolerated, as a backstop rather than the mechanism: the list is
      // filtered by plan above, so a 402 here means the plan changed under us
      // mid-sync. Not a reason to stop somebody opening their workspace.
      // Anything else (network, server fault) still stops.
      if (!isPlanLockedError(version, error)) throw error;
    }
    onProgress?.({ completed: index + 1, total: versions.length, version, status: "ready" });
  }
  return available;
};

export const useBibleSync = (enabled = true) => {
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkAndHydrateTargetVersion = useCallback(
    async (version: string, updateSyncState: boolean = true) => {
      try {
        if (updateSyncState) setIsSyncing(true);
        setError(null);
        await ensureBibleVersionCached(version);
      } catch (err: any) {
        console.error(`[Offline Bible] Failed to sync ${version}:`, err);
        setError(err?.message || "Failed to sync offline bible");
      } finally {
        if (updateSyncState) setIsSyncing(false);
      }
    },
    []
  );

  const hydrateDefaultVersions = useCallback(async () => {
    setIsSyncing(true);
    try {
      // Sequential, to avoid choking network and memory on a massive payload,
      // and filtered by plan so a free church fetches KJV and stops rather
      // than being refused five times.
      const wanted = await allowedVersions(["kjv", "nkjv", "amp", "msg", "esv", "niv"]);
      for (const version of wanted) await checkAndHydrateTargetVersion(version, false);
    } finally {
      setIsSyncing(false);
    }
  }, [checkAndHydrateTargetVersion]);

  const hydrateAllVersions = useCallback(async (
    onProgress?: (progress: BibleSyncProgress) => void,
  ) => {
    setIsSyncing(true);
    setError(null);
    try {
      return await syncAllBibleVersions(onProgress);
    } catch (err: any) {
      setError(err?.message || "Failed to sync offline bible");
      throw err;
    } finally {
      setIsSyncing(false);
    }
  }, []);

  // Hook will auto-hydrate default versions if not found
  // DISABLED: Auto-sync on load causes significant startup lag due to massive 6-version payload.
  // Suggest moving this to a manual "Sync for Offline" button in Settings.
  /*
  useEffect(() => {
    hydrateDefaultVersions();
  }, [hydrateDefaultVersions]);
  */

  useEffect(() => {
    if (!enabled) return;
    void checkBibleCacheRevisions().catch((err: any) => {
      console.warn('[Offline Bible] Revision manifest check failed', err);
      setError(err?.message || 'Failed to check Bible updates');
    });
    const interval = window.setInterval(() => {
      void checkBibleCacheRevisions(true).catch(() => undefined);
    }, REVISION_CHECK_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [enabled]);

  return {
    isSyncing,
    error,
    checkAndHydrateTargetVersion,
    hydrateDefaultVersions,
    hydrateAllVersions,
  };
};
