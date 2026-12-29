import { YEARLY_DISCOUNT } from "@qworship/shared";

/** Monthly or yearly, with the saving stated rather than implied. */
export function PlanIntervalToggle({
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
