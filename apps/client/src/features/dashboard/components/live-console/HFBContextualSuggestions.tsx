import { Check, X, Sparkles } from "lucide-react";
import { withoutQuoted } from "../../lib/hfbContextualDedup";
import { useHFBStore, type HFBContextualVerse } from "../../hooks/useHFBStore";

/**
 * HFBContextualSuggestions — CONTEXTUAL MODE
 *
 * The thematic engine's answer: up to three ranked verses related to what the
 * preacher is DISCUSSING. A switch inside quote mode, so it sits UNDER the
 * verbatim pill, which is the surer claim, and deliberately does not look
 * like it. Either, both or neither may be on screen.
 *
 * WHY IT LOOKS DIFFERENT, which is the whole point. A verbatim pill claims the
 * preacher is reading this verse, and an operator can check that in two
 * seconds against the words being spoken. This claims only that a verse is
 * related, and checking THAT is interpretation, done under time pressure. The
 * two must never be mistaken for each other: different colour, different
 * wording, and a plain number here where the verbatim pill has a bar.
 *
 * WHAT IS SHOWN:
 *
 *  - **Up to three, most related first.** The engine's real output is a ranked
 *    list; showing one pick throws that away.
 *  - **The theme, when the AI named one.** The scores are scores AGAINST it,
 *    so showing them without it would leave the operator nothing to check.
 *  - **A confidence per verse: the AI's judgement of how directly it speaks to
 *    that theme.** Never the similarity score, which cannot tell a right verse
 *    from a wrong one. When the AI did not answer there is no number at all,
 *    rather than one made up to fill the space.
 *
 * NOTHING HERE PROJECTS. Project hands off to the same path a confirmed quote
 * takes.
 *
 * NOTHING IS SHOWN WHILE THERE ARE NO VERSES. Lines saying it was listening,
 * following a subject or hearing prayer were tried and removed on 2026-12-30:
 * they reported the engine's workings, which no operator can act on. The
 * Context switch already says it is on.
 */

interface Props {
  onProject: (verse: HFBContextualVerse) => void;
  onDismiss: () => void;
}

export function HFBContextualSuggestions({ onProject, onDismiss }: Props) {
  const suggested = useHFBStore((s) => s.hfbContextualVerses);
  const quoted = useHFBStore((s) => s.hfbSuggestedVerse);
  const verses = withoutQuoted(suggested, quoted);
  const theme = useHFBStore((s) => s.hfbContextualTheme);

  if (verses.length === 0) return null;

  return (
    <div
      data-context-suggestions
      className="px-2.5 py-2 rounded-lg border border-dashed border-[#A78BFA]/50 bg-[#A78BFA]/10"
    >
      <div className="flex items-center mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3 h-3 text-[#A78BFA] shrink-0" />
          <span className="text-[8px] font-bold uppercase tracking-wider text-[#A78BFA]/80 shrink-0">
            Related
          </span>
          <span className="text-[9px] text-violet-200/70 truncate">
            {theme ? <>to <strong className="text-violet-100">{theme}</strong></> : "to what is being discussed"}
          </span>
        </div>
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
                {verse.confidence !== null && (
                  <span
                    className="text-[10px] font-bold text-[#A78BFA] tabular-nums shrink-0"
                    title="How directly the AI judged this verse to speak to the theme"
                  >
                    {verse.confidence}% related
                  </span>
                )}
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
