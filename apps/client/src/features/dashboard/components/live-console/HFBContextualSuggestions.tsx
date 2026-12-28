import { Check, X, Sparkles, Ear, Church } from "lucide-react";
import { useHFBStore, type HFBContextualVerse } from "../../hooks/useHFBStore";

/**
 * HFBContextualSuggestions — CONTEXTUAL MODE
 *
 * The thematic engine's answer: up to three ranked verses related to what the
 * preacher is DISCUSSING, shown in the same panel as the verbatim pill and
 * deliberately not looking like it.
 *
 * WHY IT LOOKS DIFFERENT, which is the whole point. A verbatim pill claims the
 * preacher is reading this verse, and an operator can check that in two
 * seconds against the words being spoken. This claims only that a verse is
 * related, and checking THAT is interpretation, done under time pressure. The
 * two must never be mistaken for each other: different colour, different
 * wording, and no confidence bar.
 *
 * WHAT IS SHOWN, AND WHAT IS NOT:
 *
 *  - **Three, ranked.** The engine's real output is a ranked list; showing one
 *    pick throws that away and is wrong more often than it needs to be.
 *  - **Time held, never a percentage.** Three rows reading "0.83 / 0.79 /
 *    0.74" give an operator nothing to choose with, sit next to a verbatim
 *    score that IS real, and would imply a precision the similarity score does
 *    not have. How long a verse has been held is a measured fact. Rank order
 *    already carries "this one is closest".
 *  - **No theme labels yet.** The design groups the three under a shared
 *    parent with short distinguishing labels ("sacrificial" / "of enemies").
 *    That needs the theme hierarchy, which is not built — so the verse text is
 *    what distinguishes the rows, rather than a label invented here. Inventing
 *    one would be asserting a taxonomy the engine does not have.
 *
 * NOTHING HERE PROJECTS. Project hands off to the same path a confirmed quote
 * takes.
 *
 * THE WAITING STATES EXIST BECAUSE SILENCE LOOKED LIKE A FAULT. The engine
 * needs agreement across windows before it may speak, so there is a stretch
 * where it is working and the panel had nothing to say about that — identical
 * to the panel of an engine that is switched off. It now distinguishes three
 * silences: it has nothing, it is getting somewhere, and it is deliberately
 * not listening because the speaker is reciting rather than teaching.
 *
 * WHAT IT STILL WILL NOT SAY IS THE SUBJECT. There is no theme in this engine
 * to name — no taxonomy, no subject detection; it retrieves verses and counts
 * agreement between them. The nearest nameable thing is the passage leading
 * before the gate, and that is precisely what the gate exists to suppress: on
 * real sermons it is routinely a census line or a thanksgiving formula.
 * "Finding scriptures about Numbers 2" would be worse than silence — broken
 * AND wrong — and would spend the credibility the quiet is buying. How CLOSE
 * the engine is can be said honestly; what it is close to cannot, until the
 * hierarchy exists.
 */

interface Props {
  onProject: (verse: HFBContextualVerse) => void;
  onDismiss: () => void;
}

const held = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
};

export function HFBContextualSuggestions({ onProject, onDismiss }: Props) {
  const verses = useHFBStore((s) => s.hfbContextualVerses);
  const progress = useHFBStore((s) => s.hfbContextualProgress);

  // Silence is the normal answer for this engine, so it says WHICH silence
  // rather than leaving a blank space that reads as something being broken.
  if (verses.length === 0) {
    if (progress.reciting) {
      return (
        <p className="flex items-center gap-1.5 text-[10px] text-gray-600 italic px-1">
          <Church className="w-3 h-3 shrink-0 text-gray-600" />
          Not listening — this sounds like prayer or praise
        </p>
      );
    }
    if (progress.forming > 0 && progress.needed > 0) {
      return (
        <div className="px-1">
          <p className="flex items-center gap-1.5 text-[10px] text-[#A78BFA]/80 italic">
            <Ear className="w-3 h-3 shrink-0 animate-pulse" />
            Following the subject… finding related scripture
          </p>
          {/* How close, never to what. Segments rather than a percentage: the
              evidence is a small count, and a percentage would imply a
              precision it does not have. */}
          <div className="mt-1 flex items-center gap-0.5" aria-hidden>
            {Array.from({ length: progress.needed }).map((_, i) => (
              <span
                key={i}
                className={`h-0.5 flex-1 rounded-full transition-colors ${
                  i < progress.forming ? "bg-[#A78BFA]/70" : "bg-gray-800"
                }`}
              />
            ))}
          </div>
        </div>
      );
    }
    return (
      <p className="text-[10px] text-gray-700 italic px-1">
        Listening for themes… nothing related yet
      </p>
    );
  }

  // The longest-held candidate dates the group: it is the one that has been
  // on the preacher's subject longest, and the tracker ranks by exactly that.
  const longest = Math.max(...verses.map((v) => v.heldMs));

  return (
    <div className="px-2.5 py-2 rounded-lg border border-dashed border-[#A78BFA]/50 bg-[#A78BFA]/10">
      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3 h-3 text-[#A78BFA] shrink-0" />
          <span className="text-[8px] font-bold uppercase tracking-wider text-[#A78BFA]/80 shrink-0">
            Related
          </span>
          <span className="text-[9px] text-violet-200/70 truncate">
            to what is being discussed
          </span>
        </div>
        <span
          className="text-[9px] font-semibold tabular-nums text-[#A78BFA]/70 shrink-0"
          title="How long the engine has stayed on this subject"
        >
          held {held(longest)}
        </span>
      </div>

      <ul className="space-y-1">
        {verses.map((verse, index) => (
          <li
            key={verse.reference}
            className="flex items-start gap-1.5 group"
          >
            <span className="text-[9px] font-bold tabular-nums text-[#A78BFA]/50 pt-0.5 shrink-0 w-3">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[11px] font-bold text-violet-100 truncate">
                  {verse.reference}
                </span>
                <span className="text-[8px] text-[#A78BFA]/50 tabular-nums shrink-0">
                  {held(verse.heldMs)}
                </span>
              </div>
              <p className="text-[10px] text-gray-400 leading-snug line-clamp-2">
                {verse.text}
              </p>
            </div>
            <button
              onClick={() => onProject(verse)}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide bg-[#A78BFA]/20 text-violet-100 border border-[#A78BFA]/40 hover:bg-[#A78BFA]/30 transition-all shrink-0"
              title={`Project ${verse.reference}`}
            >
              <Check className="w-2.5 h-2.5" />
              Project
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-1.5 flex items-center">
        <button
          onClick={onDismiss}
          className="flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide text-gray-500 hover:text-gray-300 hover:bg-white/5 transition-all"
          title="Clear these suggestions"
        >
          <X className="w-2.5 h-2.5" />
          Dismiss
        </button>
        <span className="ml-auto text-[8px] uppercase tracking-wider text-gray-600">
          KJV · never projected automatically
        </span>
      </div>
    </div>
  );
}
