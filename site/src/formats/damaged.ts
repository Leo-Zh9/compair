// The readers of these files take what is left of a damaged one for the whole, and a part would seem to be removed.
// A file is refused only for what no sound one holds: zero bytes in a text, a list that is shorter than it says, or
// a last line without its numbers.

import { Damaged } from "./unsupported.ts";

type Gltf = {
  meshes?: { primitives: { attributes?: { POSITION?: number }; indices?: number }[] }[];
  accessors?: { count?: number; bufferView?: number; byteOffset?: number; type?: string; componentType?: number }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteStride?: number; extensions?: object }[];
};

export const damaged = (type: string) => new Damaged(`This ${type} file is damaged, and parts may be missing from it. Download or export it again.`);

// Zeros after the end do no harm. In UTF-16 every other byte is one, from the first letter on.
function zeros(text: string) {
  const first = text.indexOf("\0");
  return first > 3 && /[^\0\s]/.test(text.slice(first));
}

// The text of a drawing, a board or an STL. What a hole of zero bytes has taken away would be listed as an edit.
export function checkText(text: string, type: string) {
  if (zeros(text)) throw damaged(type);
  return text;
}

// Whether the corners between two places of a file have a hole. A sound row of numbers can be all zeros, but not two and
// what is around them: the longest run in 500 real files has 40 bytes.
export function hole(bytes: Uint8Array, from: number, to: number, row: number) {
  const most = Math.max(64, 2 * row);
  for (let i = from, start = from; i < to; i++) {
    if (bytes[i]) start = i + 1;
    else if (i - start >= most - 1) return true;
  }
  return false;
}

function countNumbers(text: string) {
  let count = 0;
  for (let i = 0, gap = true; i < text.length; i++) {
    const space = text.charCodeAt(i) <= 32;
    if (gap && !space) count++;
    gap = space;
  }
  return count;
}

export function checkDae(text: string) {
  if (zeros(text)) throw damaged("DAE");
  text = text.replace(/<!\[CDATA\[|\]\]>/g, " "); // numbers can stand in one
  const announced = (attributes: string) => +(/\bcount\s*=\s*["']\s*(\d+)/.exec(attributes)?.[1] ?? 0);
  for (const [, attributes, list, next = ""] of text.matchAll(/<float_array\b([^>]*)(?<!\/)>([^<]*)(<\/[\w:]*)?/g))
    if (next && (next !== "</float_array" || countNumbers(list) < announced(attributes))) throw damaged("DAE");
  for (const [, kind, attributes, inside] of text.matchAll(/<(triangles|polylist)\b([^>]*)(?<!\/)>([^]*?)<\/\1>/g)) {
    const count = announced(attributes), corners = Array.from(inside.matchAll(/<p\b[^>]*>([^<]*)/g), ([, list]) => countNumbers(list)).reduce((sum, n) => sum + n, 0);
    const each = 1 + Math.max(0, ...Array.from(inside.matchAll(/<input\b[^>]*\boffset\s*=\s*["']\s*(\d+)/g), ([, offset]) => +offset));
    const sides = /<vcount\b[^>]*>([^<]*)/.exec(inside)?.[1] ?? "";
    const expected = kind === "triangles" ? 3 * count : sides.split(/\s+/).reduce((sum, n) => sum + +n, 0);
    if (corners < expected * each || (kind === "polylist" && countNumbers(sides) < count)) throw damaged("DAE");
  }
}

// Returns what to say beside the result when the file may be cut off, but could also be meant like that.
export function checkObj(text: string) {
  if (zeros(text)) throw damaged("OBJ");
  const start = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1; // many sound files have no line end here
  const [kind, ...values] = text.slice(start).replace(/#.*|\x1a/g, "").trim().split(/\s+/);
  const short = values.length < 3;
  const forms = values.map((corner) => corner.replace(/-?\d+/g, "0")), ending = forms.pop() ?? "";
  const cut =
    kind === "f" ? (ending.endsWith("/") && !forms.includes(ending)) || (new Set(forms).size === 1 && ending.length < forms[0].length) || // such as 1//2 3//4 5
      (short && !/^[ \t]*f(?:[ \t]+[^\s#]+){0,2}[ \t]*$/m.test(text.slice(0, start))) // some programs write a line as a face
    : /^v[nt]?$/.test(kind) && ((kind === "vt" ? !values.length : short) || /(?:^|\de)[-+]?$/i.test(values.at(-1)!)); // 1.5e-
  if (cut) throw new Error("This OBJ file is cut off. Its end is missing. Download or export it again.");

  // The corners after the last face, when no line, point or curve follows that can use them
  let after = 0, line = "";
  for (let at = text.length, from; at > 0 && !/^\s*f\s/.test(line); at = from) {
    from = text.lastIndexOf("\n", at - 1);
    line = text.slice(from + 1, at);
    if (/^\s*(?:[lp]|curv)\s/.test(line)) return;
    if (/^\s*v\s/.test(line)) after++;
  }
  if (!after || !/^[ \t]*f\s/m.test(text)) return;
  const known = text.match(/^[ \t]*v\s/gm)!.length - after;
  const inUse = Array.from(text.matchAll(/^[ \t]*[flp]\s(.*)/gm)).some(([, list]) => list.split(/\s+/).some((corner) => parseInt(corner) > known));
  return inUse ? undefined : "At least one OBJ file may be cut off. It ends with corners that no face uses.";
}

// The corners and indices of a GLB. Those of a shape without size can all be zero.
export function checkGlb(bytes: Uint8Array, start: number, { meshes = [], accessors = [], bufferViews = [] }: Gltf) {
  const used = new Set(meshes.flatMap(({ primitives }) => primitives.flatMap(({ attributes, indices }) => [attributes?.POSITION, indices])));
  for (const at of used) {
    const { count = 0, bufferView = -1, byteOffset = 0, type, componentType = 0 } = accessors[at ?? -1] ?? {}, view = bufferViews[bufferView];
    if (!view || view.buffer || view.extensions) continue;
    const size = (type === "VEC3" ? 3 : 1) * ({ 5120: 1, 5121: 1, 5122: 2, 5123: 2 }[componentType] ?? 4), row = view.byteStride ?? size;
    const from = start + (view.byteOffset ?? 0) + byteOffset, part = bytes.subarray(from, from + row * count);
    if (hole(part, 0, part.length, row) && part.some(Boolean)) throw damaged("GLB");
  }
}

// A glTF says how many bytes each of its buffers has.
export function checkBuffers(type: string, buffers: { byteLength?: number; uri?: string; extensions?: object }[] = [], binary?: number) {
  buffers.forEach(({ byteLength = 0, uri, extensions }, i) => {
    if (!uri && (i || binary === undefined || extensions)) return; // to be filled by an extension
    const data = uri?.slice(uri.indexOf(",") + 1).replace(/=/g, "").length;
    if ((data === undefined ? binary! : Math.floor((data * 3) / 4)) + 3 < byteLength) throw damaged(type); // some programs round it up to 4
  });
}
