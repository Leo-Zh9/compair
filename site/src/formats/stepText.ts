const letter = (hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff));
// A line of a STEP file ends anywhere, also inside a word, and the break is no part of it. Other letters are
// written as they are, or in one of four codes.
export const decoded = (text: string) => text.replace(/[\r\n]+/g, "").replaceAll("''", "'")
  .replace(/\\X2\\((?:[\dA-F]{4})+)\\X0\\/gi, (_, hex: string) => hex.replace(/.{4}/g, letter))
  .replace(/\\X4\\((?:[\dA-F]{8})+)\\X0\\/gi, (_, hex: string) => hex.replace(/.{8}/g, letter))
  .replace(/\\X\\([\dA-F]{2})/gi, (_, hex: string) => letter(hex))
  .replace(/\\S\\([ -~])/g, (_, low: string) => String.fromCharCode(low.charCodeAt(0) + 128))
  .replaceAll("\\\\", "\\");

export function textOf(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

// The entities of a STEP file that have a wanted type, with the numbers of those that they name. Read letter by letter
// as the CAD kernel does: a text only ends where a comma or a bracket follows, and a comment can stand anywhere.
export type StepEntity = { types: string[]; refs: number[]; text: string };
export function entitiesOf(bytes: Uint8Array, wanted: (type: string) => boolean) {
  const all = textOf(bytes), code = (i: number) => all.charCodeAt(i), found = new Map<number, StepEntity>();
  const digit = (c: number) => c >= 48 && c < 58, word = (c: number) => digit(c) || c === 95 || ((c | 32) >= 97 && (c | 32) <= 122);
  // Where the blanks and comments end that begin at i
  const skip = (i: number) => {
    while (i < all.length) {
      if (code(i) <= 32) i++;
      else if (code(i) === 47 && all[i + 1] === "*") i = all.indexOf("*/", i + 2) < 0 ? all.length : all.indexOf("*/", i + 2) + 2;
      else break;
    }
    return i;
  };
  let id = 0, start = 0, types: string[] = [], refs: number[] = [];
  const close = (end: number) => {
    if (!types.some(wanted)) return;
    const before = found.get(id); // a second entity with this number does not hide the first
    if (before) before.types.push(...types), refs.forEach((ref) => before.refs.push(ref));
    else found.set(id, { types, refs, text: all.slice(start, end) });
  };
  for (let i = skip(0); i < all.length; i = skip(i)) {
    const c = code(i), from = i++;
    if (c === 39) {
      for (let next = 0; next !== 41 && next !== 44; next = code(i)) {
        i = all.indexOf("'", i) + 1;
        if (!i) i = all.length;
        const end = i;
        while (code(i) === 32 || code(i) === 10 || code(i) === 13) i++;
        if (end === all.length) break;
      }
    } else if (c === 35) {
      let number = 0;
      for (; digit(code(i)); i++) number = 10 * number + code(i) - 48;
      if (all[skip(i)] === "=") close(from), ([id, start, types, refs] = [number, from, [], []]);
      else refs.push(number);
    } else if (word(c)) {
      while (word(code(i))) i++;
      if (all[skip(i)] === "(") types.push(all.slice(from, i).toUpperCase());
    }
  }
  close(all.length);
  return found;
}
