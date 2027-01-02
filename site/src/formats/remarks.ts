import { finest } from "./settings.ts";
import type { Remark, Report } from "../types.ts";

// The comment prints a remark, so it holds fixed words and numbers, never words from a file.
// The Action (sentence() in result_file.py) refuses a result whose remark has a character that no remark had before,
// such as "&" or an arrow. Add the character there first.
export function remark(report: Report, found: Remark) {
  (report.remarks ??= []).push(found);
  (report.notes ??= []).push(found.text);
}

export const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : noun.endsWith("ss") ? "es" : "s");

// The largest distance between the surfaces of a part, and how much of it other triangles cannot explain.
export type Gap = { mm: number; sure: number; name: string; partOf?: number; beside?: number; unsure?: boolean }; // `beside` counts the bodies of a part that is listed
export const mm = (n: number) => Number(n.toPrecision(2)) + " mm";
const small = (n: number) => mm(n) + (Number(n.toPrecision(2)) < 0.1 ? ` (${Number((1000 * n).toPrecision(2))} µm)` : "");

// Parts that differ by less than the threshold. Beside other changes the sentence counts them. The
// reasons are only given when the points were close enough to find a small hole.
export function belowThreshold(
  gaps: Gap[], tolerance: number, others: boolean, close: boolean, model?: { size: number; unit: string }, cadUnverified = false,
  source = "source CAD",
) {
  const most = gaps.reduce((n, gap) => Math.max(n, gap.mm), 0), sure = gaps.reduce((n, gap) => Math.max(n, gap.sure), 0);
  const unsure = gaps.filter((gap) => gap.unsure || !gap.sure).length;
  const listed = gaps.filter((gap) => gap.beside), bodies = listed.reduce((n, gap) => n + gap.beside!, 0), whole = gaps.length - listed.length;
  const which = [
    whole > 0 && count(whole, "other part"),
    bodies > 0 && `${bodies === 1 ? "another body" : bodies + " other bodies"} of ${listed.length === 1 ? "a listed part" : "listed parts"}`,
  ].filter(Boolean).join(" and ");
  return [
    cadUnverified
      ? `Largest measured mesh gap ${others ? `of ${which} ` : ""}is ${small(most)}. Whether the ${source} exceeds the threshold of ${tolerance} mm is unverified.`
      : `The surfaces ${others ? `of ${which} ` : ""}differ by up to ${small(most)}, too little to be listed as a change at the threshold of ${tolerance} mm.`,
    // Next to the smallest threshold a difference can be missed there as well.
    sure >= 2 * finest && tolerance > finest && (cadUnverified ? `A surface threshold of ${finest} mm may help locate the difference.` : `A surface threshold of ${finest} mm shows where.`),
    close && unsure > 0 && (sure ? `In ${count(unsure, "part")} it can also be another export of the same shape.` : "That can be a small edit or another export of the same shape."),
    model && `The model is ${mm(model.size)} across, read as ${model.unit}. If that is not its size, change the unit setting.`,
  ].filter(Boolean).join(" ");
}

// The bodies of one part count once, with the largest difference.
export function perPart(gaps: Gap[]) {
  const parts = new Map<number | Gap, Gap>();
  for (const gap of [...gaps].sort((a, b) => b.mm - a.mm)) {
    const known = parts.get(gap.partOf ?? gap);
    if (known) Object.assign(known, {
      sure: Math.max(known.sure, gap.sure),
      ...((!known.sure || known.unsure || !gap.sure || gap.unsure) && { unsure: true }),
      beside: (known.beside ?? 0) + (gap.beside ?? 0),
    });
    else parts.set(gap.partOf ?? gap, { ...gap });
  }
  return [...parts.values()];
}

export function byName(gaps: Gap[]) {
  const parts = new Map<string, { name: string; count: number; mm: number }>();
  for (const { name, mm } of gaps)
    if (!parts.has(name)) parts.set(name, { name, count: 1, mm });
    else parts.get(name)!.count++;
  return [...parts.values()];
}

// What a file holds and the comparison leaves out. The difference is a sentence, or empty when there is none.
export function leftOut(counts: [noun: string, n: number][], difference: string): Remark {
  const list = counts.map(([noun, n]) => count(n, noun)).join(", ");
  return { kind: "left_out", text: `Left out: ${list}. ${difference || "The same in both files."}`, differs: !!difference };
}

// What a file holds and nobody compared. It cannot be called the same, and only another number is a difference.
export function notCompared(old: Map<string, number>, now: Map<string, number>): Remark | undefined {
  if (!old.size && !now.size) return undefined;
  const [before, after] = [old, now].map((all) => [...all].sort().map(([noun, n]) => count(n, noun)).join(", ") || "nothing");
  const differs = before !== after;
  return { kind: "not_compared", text: differs ? `Not compared in the old file: ${before}. In the new one: ${after}.` : `Not compared: ${before}.`, differs };
}

// Pieces that are left out, by noun. Each is the text that the file has for it, without its handles, and the
// style that it uses. In a block its layer and place follow. A long text is kept and compared once, however often
// a drawing uses it.
export type Long = { text: string };
export type Piece = (string | Long)[];
export type Pieces = Map<string, Piece[]>;

type Tally = { n: number; next: Map<string | number, Tally> };

// The places of texts, and the shapes of filled areas, cannot be compared in a drawing that was turned or mirrored.
export function comparePieces(base: Pieces, head: Pieces, placed = true) {
  const counts: [string, number][] = [],
    differing: string[] = [];
  const texts = new Map<string, number>(),
    known = new Map<Long, number>();
  const number = (long: Long) => {
    if (!known.has(long)) {
      if (!texts.has(long.text)) texts.set(long.text, texts.size);
      known.set(long, texts.get(long.text)!);
    }
    return known.get(long)!;
  };
  const tally = (all: Tally, piece: Piece) => piece.reduce((at, part) => {
    const key = typeof part === "string" ? part : number(part);
    if (!at.next.has(key)) at.next.set(key, { n: 0, next: new Map() });
    return at.next.get(key)!;
  }, all);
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
  const unsure = placed ? [] : [`Their places${counts.some(([noun]) => noun === "filled area") ? " and the shapes of filled areas" : ""} were not compared.`];
  const said = [...(differing.length ? [differing.join(", ") + "."] : []), ...unsure].join(" ");
  return counts.length ? leftOut(counts, said) : undefined;
}

// The same for what is only counted: how often each text is there
export function compareCounts(base: Map<string, Map<string, number>>, head: Map<string, Map<string, number>>) {
  const counts: [string, number][] = [], differing: string[] = [];
  for (const noun of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const [old, now] = [base, head].map((side) => side.get(noun) ?? new Map<string, number>());
    const all = Math.max(...[old, now].map((side) => [...side.values()].reduce((sum, n) => sum + n, 0)));
    const same = [...old].reduce((sum, [text, n]) => sum + Math.min(n, now.get(text) ?? 0), 0);
    counts.push([noun, all]);
    if (all > same) differing.push(count(all - same, noun) + (all - same === 1 ? " differs" : " differ"));
  }
  return counts.length ? leftOut(counts, differing.length ? differing.join(", ") + "." : "") : undefined;
}
