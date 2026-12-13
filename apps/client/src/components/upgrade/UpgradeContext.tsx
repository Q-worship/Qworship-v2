import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { FeatureId } from "@qworship/shared";
import { PlanSelectionModal } from "./PlanSelectionModal";
import { ListenBlockedModal, type ListenBlockedReason } from "./ListenBlockedModal";

/**
 * One place that opens the plan modal, from anywhere.
 *
 * Locked controls are scattered across the Live Console, the media library
 * and the slide canvas — all different features, none of which may import
 * from another. A context mounted once at the app root is how they share one
 * modal without sharing a feature folder.
 *
 * The feature that prompted it travels with the request, so the modal can
 * lead with the thing the person just tried to do rather than a generic
 * pitch. Somebody who pressed NIV should be told about Bible versions.
 */

interface UpgradeContextValue {
  /** Open the plan modal, optionally highlighting what was just refused. */
  openUpgrade: (featureId?: FeatureId) => void;
  closeUpgrade: () => void;
  /**
   * Explain why hands-free listening would not start, then offer the plans.
   *
   * Separate from `openUpgrade` because an allowance is not a feature: no
   * `FeatureId` describes "out of hours", and the plan modal alone does not
   * say what happened. Lives here for the same reason the plan modal does —
   * the Live Console and the dashboard widget both start listening, they may
   * not import from one another, and one dialog mounted at the root is how
   * they share it.
   */
  openListenBlocked: (reason: ListenBlockedReason) => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

export function UpgradeProvider({ children }: { children: ReactNode }) {
  const [reason, setReason] = useState<FeatureId | null>(null);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState<ListenBlockedReason | null>(null);

  const openUpgrade = useCallback((featureId?: FeatureId) => {
    setReason(featureId ?? null);
    // Never both at once: arriving at the plans is the end of the explanation,
    // and a dialog left open behind another is how a modal becomes a trap.
    setBlocked(null);
    setOpen(true);
  }, []);

  const closeUpgrade = useCallback(() => setOpen(false), []);

  const openListenBlocked = useCallback((next: ListenBlockedReason) => {
    setBlocked(next);
  }, []);

  const value = useMemo(
    () => ({ openUpgrade, closeUpgrade, openListenBlocked }),
    [openUpgrade, closeUpgrade, openListenBlocked],
  );

  return (
    <UpgradeContext.Provider value={value}>
      {children}
      <PlanSelectionModal open={open} onOpenChange={setOpen} reason={reason} />
      <ListenBlockedModal
        reason={blocked}
        open={blocked !== null}
        onOpenChange={(next) => {
          if (!next) setBlocked(null);
        }}
        // Hands straight over: the plan modal already carries both the plans
        // and the hour packs, so there is nothing else to route through.
        onContinue={() => openUpgrade()}
      />
    </UpgradeContext.Provider>
  );
}

/**
 * Open the plan modal.
 *
 * Returns a no-op outside the provider rather than throwing. A locked badge
 * that does nothing is a small disappointment; a crash during a service
 * because a component was rendered somewhere unexpected is not.
 */
export function useUpgradePrompt(): UpgradeContextValue {
  const context = useContext(UpgradeContext);
  if (context) return context;
  return { openUpgrade: () => {}, closeUpgrade: () => {}, openListenBlocked: () => {} };
}
