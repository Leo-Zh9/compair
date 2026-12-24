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

// The entities of some types, with their texts and the numbers of the entities that they name.
export function entitiesOf(bytes: Uint8Array, types: string[]) {
  const all = textOf(bytes), text = all.includes("/*") ? all.replace(/'[^']*'|\/\*[^]*?\*\//g, (found) => (found[0] === "'" ? found : " ")) : all;
  const entity = new RegExp(String.raw`#(\d+)\s*=\s*(${types.join("|")})\s*\(([^';]*(?:'[^']{0,9999}'[^';]*){0,99})\)\s*;`, "gi");
  return new Map(Array.from(text.matchAll(entity), ([, id, type, rest]) => [+id, {
    type: type.toUpperCase(), rest, refs: Array.from(rest.replace(/'[^']*'/g, "").matchAll(/#(\d+)/g), ([, ref]) => +ref),
  }]));
}
