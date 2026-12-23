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

// Pieces that are left out, by noun. Each is the text that the file has for it, without its handles. In a
// block that follows its layer and place, so that the text is kept once however often the block is placed.
export type Pieces = Map<string, string[][]>;

type Tally = { n: number; next: Map<string, Tally> };
function tally(all: Tally, piece: string[]) {
  return piece.reduce((at, part) => {
    if (!at.next.has(part)) at.next.set(part, { n: 0, next: new Map() });
    return at.next.get(part)!;
  }, all);
}

export function comparePieces(base: Pieces, head: Pieces) {
  const counts: [string, number][] = [],
    differing: string[] = [];
  for (const noun of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const [old, now] = [base.get(noun) ?? [], head.get(noun) ?? []];
    const left: Tally = { n: 0, next: new Map() };
    for (const piece of old) tally(left, piece).n++;
    let same = 0;
    for (const piece of now) {
      const found = tally(left, piece);
      if (!found.n) continue;
      found.n--;
      same++;
    }
    // A piece that was edited is one difference, not one removed and one added.
    const all = Math.max(old.length, now.length);
    counts.push([noun, all]);
    if (all > same) differing.push(count(all - same, noun) + (all - same === 1 ? " differs" : " differ"));
  }
  return counts.length ? leftOut(counts, differing.length ? differing.join(", ") + "." : "") : undefined;
}
