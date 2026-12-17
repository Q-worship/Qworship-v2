import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import type { FeatureId } from "@qworship/shared";
import { useFeature } from "@/hooks/useCapabilities";
import { useUpgradePrompt } from "./UpgradeContext";
import { cn } from "@/lib/utils";

/**
 * A control the plan does not include: visible, pressable, and explained.
 *
 * Shown rather than hidden, on purpose. A feature nobody can see is a
 * feature nobody buys, and a volunteer who cannot find a feature will open a
 * support ticket rather than a plan page.
 *
 * NOT dimmed and NOT disabled, also on purpose, and this is a reversal: it
 * used to render the control greyed out and inert. A disabled control cannot
 * explain itself — it just sits there looking broken — so the only thing it
 * teaches is that something is wrong with the app. Pressing this one says
 * what the feature is and that Standard includes it, and the plans are one
 * further click from there. The lock pip is what marks it, not a grey wash.
 *
 * The original worry still stands and is still answered: a control that
 * looks ready and then FAILS is a trick, and this product is used in front
 * of a congregation. Nothing here reaches the underlying action — the child
 * never receives the click — so there is no silent failure to be had.
 */

interface LockedProps {
  feature: FeatureId;
  children: ReactNode;
  /** Hide the little lock pip, for dense rows where it would be noise. */
  hideBadge?: boolean;
  className?: string;
}

export function Locked({ feature, children, hideBadge, className }: LockedProps) {
  const { allowed, label, blurb } = useFeature(feature);
  const { openFeatureNotice } = useUpgradePrompt();

  // Available: render exactly what was passed, wrapping nothing. No stray
  // div is left in the tree to disturb a parent's grid or flex layout.
  if (allowed) return <>{children}</>;

  return (
    <button
      type="button"
      onClick={() => openFeatureNotice(feature)}
      title={blurb}
      aria-label={`${label} — included with Standard`}
      className={cn(
        "relative inline-flex cursor-pointer rounded-lg text-left",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8b3dff]",
        className,
      )}
    >
      {/*
        The real control, rendered as it normally looks. `pointer-events-none`
        is what keeps this honest: the child never receives the click, so its
        own handler cannot fire and the wrapper's dialog is the only thing
        that happens.
      */}
      <span className="pointer-events-none select-none">{children}</span>

      {!hideBadge && (
        <span
          className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#8b3dff] shadow-sm"
          aria-hidden="true"
        >
          <Lock className="h-2.5 w-2.5 text-white" />
        </span>
      )}
    </button>
  );
}

/**
 * The same rule as a text tag, for list rows and menu items.
 *
 * Some places have no control to dim — a row in a menu, an entry in a
 * sidebar — and a lock pip floating over text reads as damage. There, the
 * word does the work instead.
 */
export function StandardTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "rounded-full bg-[#8b3dff]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#b388ff]",
        className,
      )}
    >
      Standard
    </span>
  );
}
