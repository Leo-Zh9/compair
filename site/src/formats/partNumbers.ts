import type { Change } from "../types.ts";

const letter = (hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff));
// A line of a STEP file ends anywhere, also inside a word, and the break is no part of it. Other letters are
// written as they are, or in one of four codes.
const decoded = (text: string) => text.replace(/[\r\n]+/g, "").replaceAll("''", "'")
  .replace(/\\X2\\((?:[\dA-F]{4})+)\\X0\\/gi, (_, hex: string) => hex.replace(/.{4}/g, letter))
  .replace(/\\X4\\((?:[\dA-F]{8})+)\\X0\\/gi, (_, hex: string) => hex.replace(/.{8}/g, letter))
  .replace(/\\X\\([\dA-F]{2})/gi, (_, hex: string) => letter(hex))
  .replace(/\\S\\([ -~])/g, (_, low: string) => String.fromCharCode(low.charCodeAt(0) + 128))
  .replaceAll("\\\\", "\\");

function textOf(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

// The part numbers in a STEP file, by the name of the part or assembly. The CAD kernel gives only the names.
function numbersOf(bytes: Uint8Array) {
  const string = String.raw`'([^']{0,9999}(?:''[^']{0,9999}){0,99})'`; // no text of a damaged file is too long for this
  const names = new Map<string, string[]>();
  for (const [, ...written] of textOf(bytes).matchAll(new RegExp(String.raw`=\s*PRODUCT\s*\(\s*${string}\s*,\s*${string}`, "g"))) {
    const [number, name] = written.map(decoded);
    if (!name) continue; // the kernel takes the number as the name then
    // A program that takes the name as the number counts equal ones, because each has to be there once: Screw, Screw_1.
    names.set(name, [...(names.get(name) ?? []), number.replace(/_\d+$/, "") === name ? name : number]);
  }
  return names;
}

function without(list: string[], other: string[]) {
  const left = [...list];
  for (const one of other) if (left.includes(one)) left.splice(left.indexOf(one), 1);
  return left.sort();
}

// The parts that kept their name and got another number. Of several with one name, nobody can say which one got which.
export function changedNumbers(base: Uint8Array, head: Uint8Array): Omit<Change, "level"> | undefined {
  const after = numbersOf(head);
  const numbers = [...numbersOf(base)].flatMap(([name, list]) => {
    const old = without(list, after.get(name) ?? []), now = without(after.get(name) ?? [], list), count = Math.min(old.length, now.length);
    const said = (list: string[]) => [...new Set(list)].map((number) => number || "none").join(", ");
    return count ? [{ name, count, before: said(old), after: said(now) }] : [];
  });
  if (!numbers.length) return undefined;
  return { category: "metadata_changed", name: "Part numbers", field: "part numbers", occ: { base: [], head: [] }, numbers };
}
