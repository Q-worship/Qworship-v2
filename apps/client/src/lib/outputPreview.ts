/**
 * Showing the real OBS/NDI output pages inside the app.
 *
 * The lower-third (`/r/<id>`) and Main (`/p/<id>`) screens are served by the
 * output service, not by this app, so the only way to see them used to be a
 * second browser tab or OBS itself - and the Lower Third page had no preview at
 * all, just a "Sent to stream" toast. The preview window embeds the very same
 * pages OBS loads, at their native 1920x1080, scaled down to fit.
 */

export type OutputKind = "lowerThird" | "main";

/** The size OBS browser sources are told to use, and the pages lay themselves out for. */
export const OUTPUT_WIDTH = 1920;
export const OUTPUT_HEIGHT = 1080;

export const OUTPUT_LABEL: Record<OutputKind, string> = {
  lowerThird: "Lower third",
  main: "Main (NDI)",
};

/** `/r/` serves the lower-third page, `/p/` the main presentation page. */
const OUTPUT_PATH: Record<OutputKind, string> = {
  lowerThird: "r",
  main: "p",
};

/**
 * The page OBS loads for this person, or null when we do not know who they are.
 * (Not a `/me` room: that is a placeholder nobody ever pushes to.)
 */
export function outputUrl(
  kind: OutputKind,
  baseUrl: string,
  userId: string | number | null | undefined,
): string | null {
  if (userId === null || userId === undefined || String(userId).trim() === "") return null;
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/${OUTPUT_PATH[kind]}/${encodeURIComponent(String(userId))}`;
}

/**
 * How much to shrink a 1920-wide page to fit a box `containerWidth` wide.
 * Never enlarges past native size, and never collapses to nothing while the
 * box is still being laid out (a width of 0 is the layout not being ready yet).
 */
export function fitScale(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0.25;
  return Math.min(1, Math.max(0.05, containerWidth / OUTPUT_WIDTH));
}
