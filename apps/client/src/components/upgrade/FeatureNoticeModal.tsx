import { Lock } from "lucide-react";
import { FEATURES, type FeatureId } from "@qworship/shared";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { UPGRADE_DIALOG_LAYER, UPGRADE_OVERLAY_LAYER } from "./layers";

/**
 * What the control you just pressed is, and that Standard includes it.
 *
 * The first of two steps. Pressing a Standard control used to open the plan
 * chooser directly — three plans, two billing intervals and a pack of hours,
 * arriving in one jump from a single click. That answers "what does it cost"
 * before anybody has been told what happened, and the connection between the
 * button and the price list is left for the person to infer.
 *
 * So: this says what they reached for and that their plan does not include
 * it, in one sentence, and the plans are one further click away. Nothing is
 * sold here. The pattern matches the hours dialog, which is the other place
 * something stops and has to be explained before it is priced.
 *
 * THE CONTROL BEHIND THIS IS NOT DISABLED, and that is the point of the
 * change. A greyed-out button teaches nothing: it cannot be pressed, so it
 * cannot explain itself, and a volunteer who finds one either assumes the
 * product is broken or raises a ticket. Live controls that answer when
 * pressed tell people what is happening, which is the whole reason this
 * dialog exists.
 */

interface Props {
  feature: FeatureId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Hands over to the plan chooser, carrying the feature with it. */
  onSeePlans: () => void;
}

export function FeatureNoticeModal({ feature, open, onOpenChange, onSeePlans }: Props) {
  if (!feature) return null;

  // Straight from the catalog, so the dialog, the plan card and the lock
  // badge cannot disagree about what a feature is called or what it gives.
  const { label, blurb } = FEATURES[feature];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName={UPGRADE_OVERLAY_LAYER}
        className={cn(UPGRADE_DIALOG_LAYER, "max-w-md border-white/10 bg-account-bg p-0 text-white")}
      >
        <div className="px-8 py-9 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#c9a8f5]">
            <Lock className="h-6 w-6 text-[#2a1245]" aria-hidden="true" />
          </div>

          <h2 className="mt-5 text-xl font-bold">{label}</h2>
          <p className="mt-2 text-sm font-semibold text-[#b388ff]">Included with Standard</p>

          {/*
            The catalog's own blurb, which is written as what you GET rather
            than what you lack — "Standard opens every Bible version", not
            "your plan does not include this". The second reads as a
            telling-off, and it is being read by a volunteer in front of a
            congregation.
          */}
          <p className="mt-5 text-[13px] leading-relaxed text-white/70">{blurb}</p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={onSeePlans}
              className="rounded-lg bg-[#00d2b4] px-6 py-2.5 text-sm font-semibold text-[#06231f] transition hover:bg-[#00e8c6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00d2b4]"
            >
              See plans
            </button>
            {/*
              An explicit way out, worded as a choice rather than a refusal.
              Somebody who pressed a control mid-service wants the dialog
              gone, not a decision about billing.
            */}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded-lg border border-white/25 px-6 py-2.5 text-sm font-semibold text-white/90 transition hover:border-white/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              Not now
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
