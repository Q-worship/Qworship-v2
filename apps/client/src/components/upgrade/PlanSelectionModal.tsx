import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { FEATURES, YEARLY_DISCOUNT, type FeatureId } from "@qworship/shared";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { UPGRADE_DIALOG_LAYER, UPGRADE_OVERLAY_LAYER } from "./layers";
import { PlanOptionCards } from "@/components/plans/PlanOptionCards";
import { TopUpPacks } from "@/components/plans/TopUpPacks";
import { useCapabilities } from "@/hooks/useCapabilities";
import { useBillingOverview, usePurchaseTopUp, useStartSubscription } from "@/hooks/useBilling";

/**
 * The plan chooser, opened from wherever a locked control was pressed.
 *
 * The same cards the billing screen shows, so a person who compares plans
 * here and then goes to billing is not shown two different products.
 *
 * It does NOT take payment. Choosing Standard sends them to the billing
 * screen, which owns the Stripe checkout — entitlements move only on the
 * signed webhook, and a second checkout entry point is a second place for
 * that to go wrong.
 */

/**
 * Which half of this modal the person actually came for.
 *
 * A locked feature wants the plans; "Top up hours" wants the packs, which
 * sit below them. Opening at the top and asking somebody who just declined a
 * subscription to scroll past it is how a second purchase gets abandoned.
 */
export type PlanModalFocus = "plans" | "topUp";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the person just tried to do, when we know. */
  reason: FeatureId | null;
  /** Where to open. Defaults to the plans. */
  focus?: PlanModalFocus;
}

export function PlanSelectionModal({ open, onOpenChange, reason, focus = "plans" }: Props) {
  const [, navigate] = useLocation();
  // Only once open, for the same reason the overview below is gated: this
  // component is mounted above the router, so an unconditional read asks a
  // PROTECTED endpoint on every page in the app — including the public ones,
  // where it spends a 401 on a visitor who is not signed in at all.
  const { capabilities, isTrialing, trialDaysLeft } = useCapabilities({ enabled: open });
  const [interval, setInterval] = useState<"month" | "year">("year");
  // Only once open: this component is mounted above the router, so an
  // unconditional fetch would ask for billing on every page in the app.
  const { overview, canManage } = useBillingOverview(open);
  const purchaseTopUp = usePurchaseTopUp();
  const startSubscription = useStartSubscription();

  /*
    Scroll to the packs when that is what was asked for.

    Deliberately an effect on `overview` rather than on `open`: the packs
    section is absent until billing has loaded, so scrolling on open would
    find nothing and leave the person at the plans anyway. `block: "start"`
    inside the scroll container, and smooth rather than instant — a jump with
    no motion reads as the wrong modal having opened.
  */
  const topUpRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open || focus !== "topUp") return;
    const target = topUpRef.current;
    if (!target) return;
    const frame = requestAnimationFrame(() =>
      target.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, focus, overview]);

  const goToBilling = () => {
    onOpenChange(false);
    navigate("/dashboard-subscription/plans");
  };

  /**
   * Straight to Stripe, rather than to the billing tab to choose again.
   *
   * This used to navigate, on the grounds that a second checkout entry point
   * is a second place for entitlements to go wrong. It is not: this calls the
   * same endpoint the billing tab calls, the server prices it from the
   * catalog, and Standard is still granted only by the signed webhook. What
   * the modal genuinely lacked was the slot count, which it now has.
   *
   * Buying at least as many slots as there are churches, because a network
   * cannot subscribe to fewer slots than it is already using — the same floor
   * the billing tab applies.
   *
   * Two cases still hand off rather than charge: billing not loaded yet, and
   * a deployment with no Stripe configured, where the billing screen is the
   * one place that explains why payment is unavailable.
   */
  const chooseStandard = () => {
    if (!overview || !overview.paymentsEnabled) return goToBilling();
    startSubscription.mutate({
      slots: Math.max(1, overview.slotsTotal || 1, overview.churches || 1),
      interval,
    });
  };

  const feature = reason ? FEATURES[reason] : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName={UPGRADE_OVERLAY_LAYER}
        className={cn(UPGRADE_DIALOG_LAYER, "max-w-6xl border-white/10 bg-account-bg p-0 text-white")}
      >
        <div className="max-h-[85vh] overflow-y-auto px-6 py-8 sm:px-10">
          <header className="mx-auto max-w-2xl text-center">
            {/*
              Lead with the thing they just wanted, when we know it. A generic
              "choose a plan" wastes the one moment the person has a concrete
              reason to care.
            */}
            {feature ? (
              <>
                <h2 className="text-2xl font-bold sm:text-3xl">{feature.label}</h2>
                <p className="mt-3 text-sm text-gray-300">{feature.blurb}</p>
              </>
            ) : (
              <>
                <h2 className="text-2xl font-bold sm:text-3xl">
                  Select a plan for{" "}
                  <span className="text-[#ff2d8a]">Q-worship Cloud</span>
                </h2>
                <p className="mt-3 text-sm text-gray-400">
                  Choose the plan that's right for your church.
                </p>
              </>
            )}

            {isTrialing && (
              <p className="mt-4 text-[13px] text-[#00d2b4]">
                You're on the free trial — {trialDaysLeft}{" "}
                {trialDaysLeft === 1 ? "day" : "days"} left.
              </p>
            )}

            <IntervalToggle interval={interval} onChange={setInterval} />
          </header>

          <div className="mt-10">
            <PlanOptionCards
              interval={interval}
              currentPlanId={capabilities.planId}
              // Anyone may look. Once billing has loaded and says this person
              // cannot buy, the button says so rather than opening a checkout
              // the server will refuse; until then it stays live, and the
              // server re-checks the role either way.
              canManage={overview ? canManage : true}
              busy={startSubscription.isPending}
              onChoosePaid={chooseStandard}
              onChooseFree={() => onOpenChange(false)}
            />
          </div>

          {/*
            Hours, under the plans and clearly separated from them. They are a
            different purchase — the notice inside TopUpPacks says so before
            any button — and they only make sense once there is a church to
            spend them on, so this is absent rather than empty while billing
            loads or for an account with no branches resolved yet.
          */}
          {overview && overview.branches.length > 0 && (
            <section ref={topUpRef} className="mt-14 border-t border-white/10 pt-10">
              <h3 className="text-center text-xl font-bold sm:text-2xl">
                Our pay as you go packages
              </h3>
              <div className="mt-8">
                <TopUpPacks
                  planId={overview.planId}
                  branches={overview.branches}
                  canManage={canManage}
                  busy={purchaseTopUp.isPending}
                  onBuy={(organizationId, hours) =>
                    purchaseTopUp.mutate({ organizationId, hours })
                  }
                />
              </div>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Monthly or yearly, with the saving stated rather than implied. */
function IntervalToggle({
  interval,
  onChange,
}: {
  interval: "month" | "year";
  onChange: (next: "month" | "year") => void;
}) {
  return (
    <div className="mt-6 flex items-center justify-center gap-3">
      <div className="inline-flex rounded-lg bg-account-field p-1">
        {(["month", "year"] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => onChange(option)}
            className={
              option === interval
                ? "rounded-md bg-[#00d2b4] px-4 py-1.5 text-xs font-semibold text-[#06231f]"
                : "rounded-md px-4 py-1.5 text-xs font-medium text-gray-400 hover:text-white"
            }
          >
            {option === "month" ? "Monthly" : "Yearly"}
          </button>
        ))}
      </div>
      <span className="text-xs font-semibold text-[#ffb020]">
        {Math.round(YEARLY_DISCOUNT * 100)}% Discount
      </span>
    </div>
  );
}
