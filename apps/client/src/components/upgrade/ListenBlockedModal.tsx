import { Clock } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";

/**
 * Why hands-free listening would not start, and the one thing to do about it.
 *
 * This replaces a toast, and the reason is the moment it appears in: somebody
 * has pressed listen in front of a congregation and nothing happened. A toast
 * in the corner for twenty seconds is the wrong weight for "the feature you
 * just reached for is off, and here is how to turn it back on" — it is read
 * late or not at all, and it leaves them pressing the button again.
 *
 * It is deliberately NOT shown when a running stream is cut mid-service. That
 * is the one case where a dialog over the screen would be worse than the
 * problem it describes, so the grace and stop notices stay as toasts. Only a
 * refusal to START opens this, when nobody is mid-sentence.
 *
 * Two steps rather than one, because the plan modal opens on plans and prices
 * and arriving there cold does not explain why. This says what happened in a
 * sentence, then hands over.
 */

export type ListenBlockedReason =
  | {
      kind: "hours";
      /** What the server said, which names the church and its allowance. */
      message: string;
      allowanceHours?: number;
      /** Counted over a trial window, so the allowance will not refill. */
      trialRun?: boolean;
    }
  | { kind: "trialEnded" };

interface Props {
  reason: ListenBlockedReason | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Hands over to the plan modal, which owns plans and hour packs alike. */
  onContinue: () => void;
}

export function ListenBlockedModal({ reason, open, onOpenChange, onContinue }: Props) {
  if (!reason) return null;

  const hours = reason.kind === "hours";

  const title = hours
    ? "You've used all your hands-free Bible hours"
    : "Your free trial has ended";

  // The server's own sentence where there is one: it names the church, which
  // matters on a network where only one branch has run out. Hours are per
  // church and never pooled, so "your hours" without a name would be wrong.
  const detail = hours
    ? reason.message
    : "Your trial has finished. Choose a plan to carry on with hands-free Bible.";

  /*
    What happens if they do nothing — and it genuinely differs. A church
    counted over a calendar month gets its allowance back on the 1st, so
    waiting is a real option and saying so is honest. A trial holds ONE budget
    for its whole run and never refills, so telling a trialist to wait would
    be false. The server decides which; this only renders it.
  */
  const waiting =
    hours && reason.trialRun === false
      ? "Your hours refill at the start of next month, so you can also simply wait."
      : hours
        ? "Trial hours are one allowance for the whole trial, so they will not refill before it ends."
        : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/*
        Matched to PlanSelectionModal rather than to the account cards: these
        two are the two steps of one flow and appear back to back, so they
        have to read as one surface. (The no-border rule in CLAUDE.md is about
        cards sitting on the purple account page, not a dialog floating over
        whatever the console happens to be showing.)
      */}
      <DialogContent className="max-w-md border-white/10 bg-account-bg p-0 text-white">
        <div className="p-7">
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#8b3dff]/15">
            <Clock className="h-5 w-5 text-[#b388ff]" aria-hidden="true" />
          </div>

          <h2 className="mt-5 text-xl font-bold">{title}</h2>
          <p className="mt-3 text-[14px] leading-relaxed text-white/70">{detail}</p>

          {/*
            Said before the price, not after it. Everything except the
            listening still works, and a church reading this during a service
            needs to know that before it needs to know what anything costs.
          */}
          <p className="mt-4 text-[13px] leading-relaxed text-white/50">
            Everything else is unaffected — your songs, projection, order of
            service and the on-screen Bible all carry on as normal.
          </p>

          {waiting && (
            <p className="mt-3 text-[13px] leading-relaxed text-white/50">{waiting}</p>
          )}

          <div className="mt-7 flex flex-col gap-2 sm:flex-row-reverse">
            <button
              type="button"
              onClick={onContinue}
              className="flex-1 rounded-lg bg-[#8b3dff] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#7a2fe8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8b3dff]"
            >
              Continue to purchase
            </button>
            {/*
              An explicit way out, and worded as a choice rather than a
              refusal. Somebody who cannot buy right now is often mid-service
              and simply needs the dialog gone.
            */}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex-1 rounded-lg bg-account-field px-4 py-2.5 text-sm font-semibold text-white/80 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              Not now
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
