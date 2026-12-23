import type { Remark, Report } from "../types.ts";

// The comment prints a remark, so it holds fixed words and numbers, never words from a file.
export function remark(report: Report, found: Remark) {
  (report.remarks ??= []).push(found);
  (report.notes ??= []).push(found.text);
}

export const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

// What a file holds and the comparison leaves out. The difference is a sentence, or empty when there is none.
export function leftOut(counts: [noun: string, n: number][], difference: string): Remark {
  const list = counts.map(([noun, n]) => count(n, noun)).join(", ");
  return { kind: "left_out", text: `Left out: ${list}. ${difference || "The same in both files."}`, differs: !!difference };
}

// Pieces that are left out, by noun. Each is the text that the file has for it, without its handles.
export type Pieces = Map<string, string[]>;

export function comparePieces(base: Pieces, head: Pieces) {
  const counts: [string, number][] = [],
    differing: string[] = [];
  for (const noun of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const [old, now] = [base.get(noun) ?? [], head.get(noun) ?? []];
    const left = new Map<string, number>();
    for (const piece of old) left.set(piece, (left.get(piece) ?? 0) + 1);
    let same = 0;
    for (const piece of now) {
      const n = left.get(piece) ?? 0;
      if (!n) continue;
      left.set(piece, n - 1);
      same++;
    }
    // A piece that was edited is one difference, not one removed and one added.
    const all = Math.max(old.length, now.length);
    counts.push([noun, all]);
    if (all > same) differing.push(count(all - same, noun) + (all - same === 1 ? " differs" : " differ"));
  }
  return counts.length ? leftOut(counts, differing.length ? differing.join(", ") + "." : "") : undefined;
}
