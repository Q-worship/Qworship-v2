import { AlertTriangle } from "lucide-react";
import { LT_HEALTH_MESSAGE, type LtHealth } from "@/lib/ltPush";

/**
 * A banner for when the OBS/NDI output service is missing or not answering.
 * Renders nothing while we are still checking and when all is well, so a
 * working setup never sees it.
 */
export function LtServiceNotice({
  health,
  className = "",
}: {
  health: LtHealth;
  className?: string;
}) {
  if (health === "checking" || health === "ok") return null;
  const message = LT_HEALTH_MESSAGE[health];

  return (
    <div
      role="alert"
      data-testid="lt-service-notice"
      className={`flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 ${className}`}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-400" />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-amber-200">{message.title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-amber-100/80">{message.body}</p>
      </div>
    </div>
  );
}
