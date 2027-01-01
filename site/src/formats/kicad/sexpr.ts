import { Damaged } from "../unsupported.ts";

// A list of KiCad's S-expressions: its first word, then words and lists.
export type Sexpr = [string, ...(string | Sexpr)[]];

const damaged = () => new Damaged("The KiCad file is damaged or cut off. Save it again in KiCad.");
const space = (c: number) => c === 32 || (c >= 9 && c <= 13);
const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
const deepest = 64;

// The lists directly inside the outer one, one after the other, so that a large file is never held as a whole tree.
// A list whose first word is in `whole` is not split: it holds its text, with single spaces.
export function* sexprs(text: string, name: string, whole: ReadonlySet<string>): Generator<Sexpr> {
  let at = 0;
  const skip = () => {
    while (space(text.charCodeAt(at))) at++;
  };
  function word() {
    const from = at;
    if (text[at] === '"') {
      for (at++; text[at] !== '"'; at++) {
        if (at >= text.length) throw damaged();
        if (text[at] === "\\") at++;
      }
      const inside = text.slice(from + 1, at++);
      return inside.includes("\\") ? inside.replace(/\\([^])/g, (_, c: string) => escapes[c] ?? c) : inside;
    }
    for (let c = text.charCodeAt(at); at < text.length && !space(c) && c !== 40 && c !== 41; c = text.charCodeAt(at)) at++;
    if (at === from) throw damaged();
    return text.slice(from, at);
  }
  // To the parenthesis that closes the list, which is left to read.
  function rest() {
    const from = at;
    for (let depth = 0; ; at++) {
      if (at >= text.length) throw damaged();
      if (text[at] === '"') {
        word();
        at--;
      } else if (text[at] === "(") depth++;
      else if (text[at] === ")" && !depth--) return text.slice(from, at).replace(/\s+/g, " ").trim();
    }
  }
  function open() {
    at++;
    skip();
    return word();
  }
  function list(depth: number): Sexpr {
    const found: Sexpr = [open()];
    if (whole.has(found[0])) {
      found.push(rest());
      at++;
      return found;
    }
    for (;;) {
      skip();
      if (at >= text.length || depth > deepest) throw damaged();
      if (text[at] === ")") {
        at++;
        return found;
      }
      found.push(text[at] === "(" ? list(depth + 1) : word());
    }
  }
  skip();
  if (text[at] !== "(" || open() !== name) throw new Error(`This is not a KiCad ${name === "kicad_sch" ? "schematic" : "board"}, or it is damaged. Download it or save it again in KiCad.`);
  for (;;) {
    skip();
    if (at >= text.length) throw damaged();
    if (text[at] === ")") break;
    if (text[at] !== "(") throw damaged();
    yield list(1);
  }
  at++;
  skip();
  if (at < text.length && text.charCodeAt(at)) throw damaged();
}
