import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { FeatureId } from "@qworship/shared";
import { PlanSelectionModal, type PlanModalFocus } from "./PlanSelectionModal";
import { HoursNoticeModal, type HoursNotice } from "./HoursNoticeModal";
import { FeatureNoticeModal } from "./FeatureNoticeModal";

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
  /**
   * Say what the control they just pressed is, before showing any price.
   *
   * This is what a locked control calls. `openUpgrade` is the SECOND step
   * and is for places where somebody has already asked to see plans — the
   * trial-ended screen, the notice's own button. Sending a single click
   * straight to three plans and two billing intervals skips the part where
   * we say what happened.
   */
  openFeatureNotice: (featureId: FeatureId) => void;
  /** Open the plan modal, optionally highlighting what was just refused. */
  openUpgrade: (featureId?: FeatureId) => void;
  /**
   * Open the same modal at the hour packs.
   *
   * Hours are not a feature and not a plan — a church that had one long
   * Sunday wants a pack, not a subscription — so "Top up hours" must not
   * land on the plans and ask them to scroll past what they just declined.
   */
  openTopUp: () => void;
  closeUpgrade: () => void;
  /**
   * Say where the hands-free Bible hours stand, then offer the two ways on.
   *
   * Separate from `openUpgrade` because an allowance is not a feature: no
   * `FeatureId` describes "out of hours", and the plan modal alone does not
   * say what happened. Lives here for the same reason the plan modal does —
   * the Live Console and the dashboard widget both start listening, they may
   * not import from one another, and one dialog mounted at the root is how
   * they share it.
   */
  openHoursNotice: (notice: HoursNotice) => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

export function UpgradeProvider({ children }: { children: ReactNode }) {
  const [reason, setReason] = useState<FeatureId | null>(null);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<HoursNotice | null>(null);
  const [feature, setFeature] = useState<FeatureId | null>(null);
  const [focus, setFocus] = useState<PlanModalFocus>("plans");

  const openFeatureNotice = useCallback((featureId: FeatureId) => {
    setNotice(null);
    setFeature(featureId);
  }, []);

  const openUpgrade = useCallback((featureId?: FeatureId) => {
    setReason(featureId ?? null);
    setFocus("plans");
    // Never two at once: arriving at the plans is the end of the
    // explanation, and a dialog left open behind another is how a modal
    // becomes a trap.
    setNotice(null);
    setFeature(null);
    setOpen(true);
  }, []);

  const openTopUp = useCallback(() => {
    setReason(null);
    setFocus("topUp");
    setNotice(null);
    setFeature(null);
    setOpen(true);
  }, []);

  const closeUpgrade = useCallback(() => setOpen(false), []);

  const openHoursNotice = useCallback((next: HoursNotice) => {
    setFeature(null);
    setNotice(next);
  }, []);

  const value = useMemo(
    () => ({ openFeatureNotice, openUpgrade, openTopUp, closeUpgrade, openHoursNotice }),
    [openFeatureNotice, openUpgrade, openTopUp, closeUpgrade, openHoursNotice],
  );

  return (
    <UpgradeContext.Provider value={value}>
      {children}
      <PlanSelectionModal open={open} onOpenChange={setOpen} reason={reason} focus={focus} />
      <FeatureNoticeModal
        feature={feature}
        open={feature !== null}
        onOpenChange={(next) => {
          if (!next) setFeature(null);
        }}
        // Carries the feature through, so the plan modal still leads with
        // the thing that was wanted rather than a generic pitch.
        onSeePlans={() => feature && openUpgrade(feature)}
      />
      <HoursNoticeModal
        notice={notice}
        open={notice !== null}
        onOpenChange={(next) => {
          if (!next) setNotice(null);
        }}
        // Hands straight over: the plan modal already carries both the plans
        // and the hour packs, so there is nothing else to route through.
        onUpgrade={() => openUpgrade()}
        onTopUp={() => openTopUp()}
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
  return {
    openFeatureNotice: () => {},
    openUpgrade: () => {},
    openTopUp: () => {},
    closeUpgrade: () => {},
    openHoursNotice: () => {},
  };
}
