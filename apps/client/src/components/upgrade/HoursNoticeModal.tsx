import { Hourglass } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { UPGRADE_DIALOG_LAYER, UPGRADE_OVERLAY_LAYER } from "./layers";

/**
 * The hours running low, running out, and refusing to start — one dialog.
 *
 * Three states of one thing, drawn as one card in the design (Running Low,
 * Exhaustion mid-service, and pressing HFB on a spent allowance), so they
 * are one component here. The alternative is three near-identical modals
 * that drift apart, which is the same mistake the hand-written plan lists
 * made.
 *
 * ALL THREE INTERRUPT, INCLUDING MID-SERVICE. That is a deliberate reversal
 * of what this file used to say, decided with the design: the warning and
 * the grace notice were toasts on the grounds that a dialog over a running
 * service is worse than the problem it describes. In practice a corner toast
 * at 80% is read late or not at all, and the person who can act on it is
 * looking at the console, not the corner. The stakes are asymmetric — a
 * dialog that someone dismisses costs a click, while a warning nobody saw
 * costs the stream mid-sermon — so these are loud.
 *
 * What follows from that choice, and must not be quietly regressed:
 *
 * - Nothing here STOPS anything. The service keeps running behind the
 *   dialog; the grace window keeps counting. Dismissing is always safe.
 * - Escape and the close control always work, and neither is behind a
 *   purchase. Somebody mid-service must be able to make this go away with
 *   one key.
 *
 * The card carries exactly what the design draws: the icon, the headline,
 * the hours-left line, ONE paragraph, and the two buttons. An earlier pass
 * added two more paragraphs — that everything except the listening still
 * works, and whether the allowance refills with the month — and they were
 * taken out again. Both are true and neither is in the design; if they are
 * worth saying they belong where there is room to say them, which is the
 * notification and the email the server already sends.
 */

export type HoursNotice =
  | {
      /** 80% spent. Nothing has stopped; there is still time to act. */
      kind: "low";
      /** What the server said, which names the church and its allowance. */
      message: string;
      remainingHours?: number;
    }
  | {
      /** Spent mid-service. The grace window is keeping the stream alive. */
      kind: "grace";
      message: string;
      trialRun?: boolean;
    }
  | {
      /** Refused at the door, or cut after the grace ran out. */
      kind: "spent";
      message: string;
      /**
       * A trial's hours, which are ONE budget for the whole run.
       *
       * Changes the headline, because the two states are not the same
       * problem. A monthly church has run out until the 1st; a trialist has
       * reached the end of what the trial includes, and the way on is a
       * plan. Saying "all your hours" to both tells the trialist to wait for
       * a refill that is never coming.
       */
      trialRun?: boolean;
    }
  | { kind: "trialEnded" };

interface Props {
  notice: HoursNotice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the plan modal on the plans. */
  onUpgrade: () => void;
  /** Opens the same modal, scrolled to the hour packs. */
  onTopUp: () => void;
}

/** The headline, the hours line under it, and the body. */
function contentFor(notice: HoursNotice): {
  title: string;
  hoursLeft: string | null;
  detail: string;
} {
  switch (notice.kind) {
    case "low":
      return {
        title: "You're running low",
        // One decimal, and only when the server said: "0.0 hours left" on a
        // warning would contradict the headline, and a guess is worse than
        // an absent line.
        hoursLeft:
          typeof notice.remainingHours === "number"
            ? `${notice.remainingHours.toFixed(1)} hours left`
            : null,
        detail: notice.message,
      };
    case "grace":
      return {
        title: notice.trialRun
          ? "You have run out of trial hours"
          : "You have run out of hours",
        hoursLeft: "0 hours left",
        detail: notice.message,
      };
    case "spent":
      return {
        title: notice.trialRun
          ? "You have used up your trial hours"
          : "You have used up all your hours",
        hoursLeft: "0 hours left",
        detail: notice.message,
      };
    case "trialEnded":
      return {
        title: "Your free trial has ended",
        hoursLeft: null,
        detail: "Your trial has finished. Choose a plan to carry on with hands-free Bible.",
      };
  }
}

export function HoursNoticeModal({ notice, open, onOpenChange, onUpgrade, onTopUp }: Props) {
  if (!notice) return null;

  const { title, hoursLeft, detail } = contentFor(notice);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/*
        Matched to PlanSelectionModal rather than to the account cards: these
        two are the two steps of one flow and appear back to back, so they
        have to read as one surface. (The no-border rule in CLAUDE.md is about
        cards sitting on the purple account page, not a dialog floating over
        whatever the console happens to be showing.)
      */}
      <DialogContent
        overlayClassName={UPGRADE_OVERLAY_LAYER}
        className={cn(UPGRADE_DIALOG_LAYER, "max-w-md border-white/10 bg-account-bg p-0 text-white")}
      >
        <div className="px-8 py-9 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#c9a8f5]">
            <Hourglass className="h-6 w-6 text-[#2a1245]" aria-hidden="true" />
          </div>

          <h2 className="mt-5 text-xl font-bold">{title}</h2>

          {hoursLeft && (
            <p className="mt-2 text-sm font-semibold text-[#ff2d8a]">{hoursLeft}</p>
          )}

          <p className="mt-5 text-[13px] leading-relaxed text-white/70">{detail}</p>

          {/*
            Two destinations, because they are two different purchases and the
            right one depends on the church: a plan for one that keeps running
            out, a pack for one that had an unusually long Sunday. Both land in
            the same modal; the second opens it at the packs rather than making
            somebody scroll past the plans to find them.
          */}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={onUpgrade}
              className="rounded-lg bg-[#00d2b4] px-6 py-2.5 text-sm font-semibold text-[#06231f] transition hover:bg-[#00e8c6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00d2b4]"
            >
              Upgrade plan
            </button>
            <button
              type="button"
              onClick={onTopUp}
              className="rounded-lg border border-white/25 px-6 py-2.5 text-sm font-semibold text-white/90 transition hover:border-white/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              Top up hours
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
