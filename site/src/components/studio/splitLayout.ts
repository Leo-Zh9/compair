/** Arrange revision panes using the available stage, not the window width. */
export type SplitArrangement = "all" | "paired-columns" | "paired-rows";

export function splitArrangement(width: number, height: number, paneCount: number): SplitArrangement {
  if (paneCount <= 2 || width <= 0 || height <= 0 || (width / paneCount >= 220 && height >= 260)) return "all";
  return width >= 480 || (width >= 400 && height < 400) ? "paired-columns" : "paired-rows";
}
